/**
 * NIVORA Trading Platform — Interactive Candlestick Chart
 * Powered by TradingView Lightweight Charts v5.3.0.
 *
 * Hardened Request Lifecycle (Milestones 5.4.1 & 6.2 Stabilization):
 * - Stable primitive request identity: `${type}:${targetSymbol}:${interval}` (no object-ref refetches)
 * - Session-scoped short-lived client candle cache to avoid full-history refetches across route switches
 * - Full history fetch on initial load, followed by incremental tail polling (`limit: 5`) at 30s
 * - AbortController cancellation for both initial and polling requests
 * - Page Visibility API pausing in hidden tabs with staggered controlled return refresh
 * - HTTP 429 Retry-After & bounded exponential backoff with manual Retry button cooldown
 * - Preserves user zoom/pan state via incremental `series.update()`
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CandlestickData,
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  IChartApi,
  ISeriesApi,
  MouseEventParams,
  Time,
} from "lightweight-charts";
import {
  FitScreen,
  Refresh,
  Timeline,
  WarningAmber,
} from "@mui/icons-material";
import {
  CandleInterval,
  INITIAL_CANDLE_LIMITS,
  MarketIndexSymbol,
} from "../../api/types";
import {
  isTransientTransportOrGatewayError,
  MarketApi,
} from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { SelectedInstrument } from "../../context/MarketContext";
import {
  isBackendUnavailableError,
  useBackendReadiness,
} from "../../utils/backendReadiness";
import {
  computeBackoffDelayMs,
  extractHttpRetryInfo,
  isAbortError,
  isDocumentHidden,
  rateLimitCooldowns,
  subscribeVisibilityChange,
} from "../../utils/requestControl";
import {
  formatChartPrice,
  formatUnixTimestampToIST,
  transformEquityCandles,
  transformIndexCandles,
} from "./chart.utils";

export const CHART_POLL_INTERVAL_MS = 30000;
export const CHART_INCREMENTAL_POLL_LIMIT = 5;
export const CHART_CACHE_TTL_MS = 20000;
export const VISIBILITY_RESUME_CHART_STAGGER_MS = 500;

const CHART_COOLDOWN_KEY = "market:candles";
const INTERVALS: CandleInterval[] = ["1m", "5m", "15m", "1h", "1d"];
const MAX_CLIENT_CANDLE_CACHE_ENTRIES = 25;

interface CachedCandleSeries {
  candles: CandlestickData<Time>[];
  fetchedAtMs: number;
}

const clientCandleCache = new Map<string, CachedCandleSeries>();

export function clearChartCandleCacheForTesting(): void {
  clientCandleCache.clear();
}

function getCachedCandles(cacheKey: string): CachedCandleSeries | null {
  const entry = clientCandleCache.get(cacheKey);
  if (!entry) {
    return null;
  }
  if (Date.now() - entry.fetchedAtMs > CHART_CACHE_TTL_MS) {
    clientCandleCache.delete(cacheKey);
    return null;
  }
  return entry;
}

function setCachedCandles(cacheKey: string, candles: CandlestickData<Time>[]): void {
  if (clientCandleCache.size >= MAX_CLIENT_CANDLE_CACHE_ENTRIES) {
    const oldestKey = clientCandleCache.keys().next().value;
    if (oldestKey) {
      clientCandleCache.delete(oldestKey);
    }
  }
  clientCandleCache.set(cacheKey, {
    candles,
    fetchedAtMs: Date.now(),
  });
}

function mergeIncrementalCandles(
  existing: CandlestickData<Time>[],
  incoming: CandlestickData<Time>[]
): {
  merged: CandlestickData<Time>[];
  incrementalUpdates: CandlestickData<Time>[] | null;
} {
  if (existing.length === 0) {
    return { merged: incoming, incrementalUpdates: null };
  }
  if (incoming.length === 0) {
    return { merged: existing, incrementalUpdates: [] };
  }

  const lastExistingTime = existing[existing.length - 1].time as number;
  const byTime = new Map<number, CandlestickData<Time>>();
  for (const bar of existing) {
    byTime.set(bar.time as number, bar);
  }

  let modifiedOlderBar = false;
  for (const bar of incoming) {
    const t = bar.time as number;
    const prev = byTime.get(t);
    if (
      t < lastExistingTime &&
      prev &&
      (prev.open !== bar.open ||
        prev.high !== bar.high ||
        prev.low !== bar.low ||
        prev.close !== bar.close)
    ) {
      modifiedOlderBar = true;
    }
    byTime.set(t, bar);
  }

  const merged = Array.from(byTime.values()).sort(
    (a, b) => (a.time as number) - (b.time as number)
  );

  if (modifiedOlderBar) {
    return { merged, incrementalUpdates: null };
  }

  const incrementalUpdates = incoming.filter(
    (bar) => (bar.time as number) >= lastExistingTime
  );
  return { merged, incrementalUpdates };
}

export interface CandlestickChartProps {
  instrument: SelectedInstrument;
  interval: CandleInterval;
  onIntervalChange: (interval: CandleInterval) => void;
  className?: string;
}

interface LegendData {
  timeStr: string;
  openStr: string;
  highStr: string;
  lowStr: string;
  closeStr: string;
  diffStr: string;
  pctStr: string;
  isPositive: boolean;
  isNegative: boolean;
}

function buildLegend(
  bar: CandlestickData<Time>,
  interval: CandleInterval,
  isIndex: boolean
): LegendData {
  const diff = bar.close - bar.open;
  const pct = bar.open > 0 ? (diff / bar.open) * 100 : 0;
  return {
    timeStr: formatUnixTimestampToIST(bar.time as number, interval),
    openStr: formatChartPrice(bar.open, isIndex),
    highStr: formatChartPrice(bar.high, isIndex),
    lowStr: formatChartPrice(bar.low, isIndex),
    closeStr: formatChartPrice(bar.close, isIndex),
    diffStr: (diff >= 0 ? "+" : "") + formatChartPrice(diff, isIndex),
    pctStr: (diff >= 0 ? "+" : "") + pct.toFixed(2) + "%",
    isPositive: diff > 0,
    isNegative: diff < 0,
  };
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  instrument,
  interval,
  onIntervalChange,
  className = "",
}) => {
  const { isAuthenticated, token, user } = useAuth();
  const backendReadiness = useBackendReadiness();
  const isBackendWaking =
    backendReadiness.status === "connecting" ||
    backendReadiness.status === "waking";

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);

  // Component lifecycle and concurrency guards
  const isMountedRef = useRef<boolean>(true);
  const requestIdRef = useRef<number>(0);
  const isInitialLoadingRef = useRef<boolean>(false);
  const isPollingRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pollAbortControllerRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollFailCountRef = useRef<number>(0);
  const lastFetchedAtRef = useRef<number>(0);
  const errorWasTransientRef = useRef<boolean>(false);
  const prevReadinessStatusRef = useRef(backendReadiness.status);

  // Key session generation by user ID when available so silent JWT access-token rotations
  // for the same user do not wipe the chart or discard cached candles, while still isolating
  // distinct users (and token-only test harnesses where user is omitted).
  const sessionIdentity = !isAuthenticated
    ? "anon"
    : user?.id
    ? `uid:${user.id}`
    : `tok:${token || "anon"}`;

  const authSessionGenRef = useRef<number>(0);
  const prevSessionIdentityRef = useRef<string>(sessionIdentity);
  if (prevSessionIdentityRef.current !== sessionIdentity) {
    prevSessionIdentityRef.current = sessionIdentity;
    authSessionGenRef.current += 1;
  }

  // Track currently loaded candles to allow incremental series updates
  const lastCandlesRef = useRef<CandlestickData<Time>[]>([]);
  const loadedSeriesKeyRef = useRef<string | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [hasLoadedCandles, setHasLoadedCandles] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [isEmpty, setIsEmpty] = useState<boolean>(false);
  const [legend, setLegend] = useState<LegendData | null>(null);
  const [retryBlockedUntilMs, setRetryBlockedUntilMs] = useState<number | null>(null);
  const [retryCooldownSec, setRetryCooldownSec] = useState<number>(0);

  // Extract stable primitive instrument fields so parent re-renders with new object refs never refetch
  const instrumentType = instrument.type;
  const isIndex = instrumentType === "index";
  const instrumentId = instrument.instrumentId;
  const instrumentSymbol = instrument.symbol;
  const canonicalIndexSymbol: MarketIndexSymbol = instrument.indexSymbol
    ? instrument.indexSymbol
    : instrument.symbol === "NIFTY 50" || instrument.symbol === "NIFTY50"
    ? "NIFTY50"
    : "SENSEX";

  const targetSymbol = isIndex
    ? canonicalIndexSymbol
    : instrumentId || instrumentSymbol;
  const currentRequestKey = `${instrumentType}:${targetSymbol}:${interval}`;
  const sessionCacheKey = `${sessionIdentity}|${currentRequestKey}`;

  const activeRequestKeyRef = useRef<string>(currentRequestKey);
  activeRequestKeyRef.current = currentRequestKey;

  const activeIntervalRef = useRef<CandleInterval>(interval);
  activeIntervalRef.current = interval;
  const activeIsIndexRef = useRef<boolean>(isIndex);
  activeIsIndexRef.current = isIndex;

  // Countdown timer for manual Retry button when server returned 429 Retry-After
  useEffect(() => {
    if (!retryBlockedUntilMs) {
      setRetryCooldownSec(0);
      return;
    }

    const updateCountdown = () => {
      const remaining = retryBlockedUntilMs - Date.now();
      if (remaining <= 0) {
        setRetryBlockedUntilMs(null);
        setRetryCooldownSec(0);
      } else {
        setRetryCooldownSec(Math.ceil(remaining / 1000));
      }
    };

    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [retryBlockedUntilMs]);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // ==================== ASYNCHRONOUS CANDLE FETCHING ====================

  const fetchCandles = useCallback(
    async (isPolling: boolean = false): Promise<number> => {
      const sessionGen = authSessionGenRef.current;

      if (!isAuthenticated || !isMountedRef.current) {
        if (isMountedRef.current) {
          setLoading(false);
        }
        return CHART_POLL_INTERVAL_MS;
      }

      // Respect active HTTP 429 cooldown for both polling and manual retry
      const cooldownRemaining = rateLimitCooldowns.getRemainingMs(CHART_COOLDOWN_KEY);
      if (cooldownRemaining > 0) {
        const until = rateLimitCooldowns.getBlockedUntil(CHART_COOLDOWN_KEY);
        if (isMountedRef.current && until) {
          setRetryBlockedUntilMs(until);
        }
        return Math.max(CHART_POLL_INTERVAL_MS, cooldownRemaining);
      }

      if (isPolling) {
        // Never overlap a background poll with an in-flight initial load or previous poll
        if (isPollingRef.current || isInitialLoadingRef.current) {
          return CHART_POLL_INTERVAL_MS;
        }
        isPollingRef.current = true;
        if (pollAbortControllerRef.current) {
          pollAbortControllerRef.current.abort();
        }
        pollAbortControllerRef.current = new AbortController();
      } else {
        // User-driven selection change or initial fetch:
        if (abortControllerRef.current) {
          abortControllerRef.current.abort();
          abortControllerRef.current = null;
        }
        if (pollAbortControllerRef.current) {
          pollAbortControllerRef.current.abort();
          pollAbortControllerRef.current = null;
        }
        isPollingRef.current = false;
        isInitialLoadingRef.current = true;

        requestIdRef.current += 1;
        abortControllerRef.current = new AbortController();

        setLoading(true);
        setError(null);
        setPollError(null);
        errorWasTransientRef.current = false;
      }

      const thisRequestId = requestIdRef.current;
      const thisRequestKey = currentRequestKey;
      const thisSeries = seriesRef.current;
      const abortSignal = isPolling
        ? pollAbortControllerRef.current?.signal
        : abortControllerRef.current?.signal;

      // Full history on initial load; incremental tail on background polling once history is loaded
      const useIncrementalPoll = isPolling && lastCandlesRef.current.length > 0;
      const limit = useIncrementalPoll
        ? CHART_INCREMENTAL_POLL_LIMIT
        : INITIAL_CANDLE_LIMITS[interval];

      let nextDelayMs = CHART_POLL_INTERVAL_MS;

      try {
        let transformed: CandlestickData<Time>[] = [];

        if (isIndex) {
          const response = await MarketApi.getIndexCandles(canonicalIndexSymbol, {
            interval,
            limit,
            signal: abortSignal,
          });

          if (
            !isMountedRef.current ||
            authSessionGenRef.current !== sessionGen ||
            thisRequestId !== requestIdRef.current ||
            thisRequestKey !== activeRequestKeyRef.current ||
            seriesRef.current !== thisSeries ||
            !thisSeries
          ) {
            return CHART_POLL_INTERVAL_MS;
          }

          if (response.success && response.data && Array.isArray(response.data.candles)) {
            transformed = transformIndexCandles(response.data.candles);
          } else {
            throw new Error(response.message || "Failed to load index candle data");
          }
        } else {
          if (!instrumentId) {
            throw new Error(`Instrument ID is missing for ${instrumentSymbol}`);
          }

          const response = await MarketApi.getInstrumentCandles(instrumentId, {
            interval,
            limit,
            signal: abortSignal,
          });

          if (
            !isMountedRef.current ||
            authSessionGenRef.current !== sessionGen ||
            thisRequestId !== requestIdRef.current ||
            thisRequestKey !== activeRequestKeyRef.current ||
            seriesRef.current !== thisSeries ||
            !thisSeries
          ) {
            return CHART_POLL_INTERVAL_MS;
          }

          if (response.success && response.data && Array.isArray(response.data.candles)) {
            transformed = transformEquityCandles(response.data.candles);
          } else {
            throw new Error(response.message || "Failed to load equity candle data");
          }
        }

        if (
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          thisRequestId !== requestIdRef.current ||
          thisRequestKey !== activeRequestKeyRef.current ||
          seriesRef.current !== thisSeries ||
          !thisSeries
        ) {
          return CHART_POLL_INTERVAL_MS;
        }

        if (transformed.length === 0 && !useIncrementalPoll) {
          setIsEmpty(true);
          setHasLoadedCandles(false);
          lastCandlesRef.current = [];
          loadedSeriesKeyRef.current = sessionCacheKey;
          thisSeries.setData([]);
        } else if (transformed.length > 0) {
          const hadNoCandles = lastCandlesRef.current.length === 0;
          setIsEmpty(false);

          if (useIncrementalPoll) {
            const { merged, incrementalUpdates } = mergeIncrementalCandles(
              lastCandlesRef.current,
              transformed
            );
            if (incrementalUpdates !== null) {
              for (const bar of incrementalUpdates) {
                thisSeries.update(bar);
              }
            } else {
              thisSeries.setData(merged);
            }
            lastCandlesRef.current = merged;
          } else {
            thisSeries.setData(transformed);
            if (!isPolling || hadNoCandles) {
              chartRef.current?.timeScale().fitContent();
            }
            lastCandlesRef.current = transformed;
          }

          loadedSeriesKeyRef.current = sessionCacheKey;
          setHasLoadedCandles(true);
          setCachedCandles(sessionCacheKey, lastCandlesRef.current);

          const latest = lastCandlesRef.current[lastCandlesRef.current.length - 1];
          if (latest) {
            setLegend(buildLegend(latest, interval, isIndex));
          }
        }

        pollFailCountRef.current = 0;
        errorWasTransientRef.current = false;
        lastFetchedAtRef.current = Date.now();
        rateLimitCooldowns.clear(CHART_COOLDOWN_KEY);
        setRetryBlockedUntilMs(null);
        setError(null);
        setPollError(null);
      } catch (err: unknown) {
        if (
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          thisRequestId !== requestIdRef.current ||
          thisRequestKey !== activeRequestKeyRef.current
        ) {
          return CHART_POLL_INTERVAL_MS;
        }

        if (isAbortError(err)) {
          return CHART_POLL_INTERVAL_MS;
        }

        const retryInfo = extractHttpRetryInfo(err, "Failed to fetch market candles");
        const isTransient =
          retryInfo.isServerError ||
          isBackendUnavailableError(err) ||
          isTransientTransportOrGatewayError(err);

        if (retryInfo.isRateLimited || isTransient) {
          pollFailCountRef.current += 1;
          const backoffMs = computeBackoffDelayMs(pollFailCountRef.current, {
            retryAfterMs: retryInfo.retryAfterMs,
            baseDelayMs: CHART_POLL_INTERVAL_MS,
            maxDelayMs: 60000,
          });
          if (retryInfo.isRateLimited) {
            const until = rateLimitCooldowns.setCooldown(CHART_COOLDOWN_KEY, backoffMs);
            setRetryBlockedUntilMs(until);
          }
          nextDelayMs = Math.max(CHART_POLL_INTERVAL_MS, backoffMs);
        }

        if (isPolling || lastCandlesRef.current.length > 0) {
          // Keep existing loaded chart visible during transient background refresh glitches
          setPollError(retryInfo.message);
        } else {
          errorWasTransientRef.current = isTransient;
          setError(retryInfo.message);
        }
      } finally {
        if (isPolling) {
          isPollingRef.current = false;
        } else {
          if (thisRequestId === requestIdRef.current) {
            isInitialLoadingRef.current = false;
          }
          if (
            isMountedRef.current &&
            authSessionGenRef.current === sessionGen &&
            thisRequestId === requestIdRef.current &&
            thisRequestKey === activeRequestKeyRef.current
          ) {
            setLoading(false);
          }
        }
      }

      return nextDelayMs;
    },
    [
      isAuthenticated,
      interval,
      isIndex,
      canonicalIndexSymbol,
      instrumentId,
      instrumentSymbol,
      currentRequestKey,
      sessionCacheKey,
    ]
  );

  // ==================== LIGHTWEIGHT CHARTS LIFECYCLE ====================

  // 1. Initialize Lightweight Chart instance on mount
  useEffect(() => {
    isMountedRef.current = true;

    if (!containerRef.current) {
      return;
    }

    const container = containerRef.current;

    const chart = createChart(container, {
      width: container.clientWidth || 800,
      height: 420,
      layout: {
        background: { type: ColorType.Solid, color: "#ffffff" },
        textColor: "#555555",
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "#f0f3f8" },
        horzLines: { color: "#f0f3f8" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      rightPriceScale: {
        borderColor: "#e0e3eb",
      },
      timeScale: {
        borderColor: "#e0e3eb",
        timeVisible: interval !== "1d",
        secondsVisible: false,
      },
      localization: {
        locale: "en-IN",
        timeFormatter: (time: number) =>
          formatUnixTimestampToIST(time, activeIntervalRef.current),
        priceFormatter: (price: number) =>
          formatChartPrice(price, activeIsIndexRef.current),
      },
    });

    if (!chart) {
      return;
    }

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#089981",
      downColor: "#f23645",
      borderVisible: false,
      wickUpColor: "#089981",
      wickDownColor: "#f23645",
      priceFormat: {
        type: "custom",
        formatter: (price: number) =>
          formatChartPrice(price, activeIsIndexRef.current),
        minMove: 0.05,
      },
    });

    chartRef.current = chart;
    seriesRef.current = series;

    // Crosshair hover listener
    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!param || !param.time || !param.seriesData || !seriesRef.current) {
        const candles = lastCandlesRef.current;
        if (candles.length > 0) {
          const latest = candles[candles.length - 1];
          setLegend(
            buildLegend(latest, activeIntervalRef.current, activeIsIndexRef.current)
          );
        }
        return;
      }

      const bar = param.seriesData.get(seriesRef.current) as
        | CandlestickData<Time>
        | undefined;
      if (bar) {
        setLegend(
          buildLegend(bar, activeIntervalRef.current, activeIsIndexRef.current)
        );
      }
    });

    const resizeObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0 || !chartRef.current) {
        return;
      }
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        chartRef.current.applyOptions({ width, height });
      }
    });

    resizeObserver.observe(container);

    return () => {
      isMountedRef.current = false;
      clearPollTimer();
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (pollAbortControllerRef.current) {
        pollAbortControllerRef.current.abort();
        pollAbortControllerRef.current = null;
      }
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 2. Synchronize price format and scale options on interval / index change without destroying chart
  useEffect(() => {
    if (chartRef.current) {
      chartRef.current.applyOptions({
        timeScale: {
          timeVisible: interval !== "1d",
          secondsVisible: false,
        },
        localization: {
          locale: "en-IN",
          timeFormatter: (time: number) => formatUnixTimestampToIST(time, interval),
          priceFormatter: (price: number) => formatChartPrice(price, isIndex),
        },
      });
    }

    if (seriesRef.current) {
      seriesRef.current.applyOptions({
        priceFormat: {
          type: "custom",
          formatter: (price: number) => formatChartPrice(price, isIndex),
          minMove: 0.05,
        },
      });
    }
  }, [interval, isIndex]);

  // 3. Selection change effect: reuses fresh cache when available, else fetches initial history & chains 30s incremental polls
  useEffect(() => {
    clearPollTimer();
    pollFailCountRef.current = 0;

    if (!isAuthenticated) {
      setLoading(false);
      return;
    }

    let cancelled = false;

    const scheduleNextPoll = (delayMs: number) => {
      clearPollTimer();
      if (cancelled || isDocumentHidden()) {
        return;
      }
      pollTimerRef.current = setTimeout(async () => {
        if (cancelled || isDocumentHidden()) {
          return;
        }
        const nextDelay = await fetchCandles(true);
        if (!cancelled && !isDocumentHidden()) {
          scheduleNextPoll(nextDelay);
        }
      }, delayMs);
    };

    const cached = getCachedCandles(sessionCacheKey);
    if (cached && cached.candles.length > 0 && seriesRef.current) {
      // Reuse already-loaded history without refetching the entire dataset
      requestIdRef.current += 1;
      lastCandlesRef.current = cached.candles;
      loadedSeriesKeyRef.current = sessionCacheKey;
      lastFetchedAtRef.current = cached.fetchedAtMs;
      seriesRef.current.setData(cached.candles);
      chartRef.current?.timeScale().fitContent();
      setIsEmpty(false);
      setHasLoadedCandles(true);
      setError(null);
      setPollError(null);
      setLoading(false);
      setLegend(
        buildLegend(
          cached.candles[cached.candles.length - 1],
          interval,
          isIndex
        )
      );

      const ageMs = Date.now() - cached.fetchedAtMs;
      const remainingToNextPoll = Math.max(2000, CHART_POLL_INTERVAL_MS - ageMs);
      scheduleNextPoll(remainingToNextPoll);
    } else {
      // Clear previous instrument's/session's candles to avoid visual leakage;
      // preserve candles only when reloading the exact same symbol+timeframe+session.
      if (loadedSeriesKeyRef.current !== sessionCacheKey) {
        lastCandlesRef.current = [];
        loadedSeriesKeyRef.current = null;
        setHasLoadedCandles(false);
        if (seriesRef.current) {
          seriesRef.current.setData([]);
        }
        setLegend(null);
      }

      void (async () => {
        const nextDelay = await fetchCandles(false);
        if (!cancelled && !isDocumentHidden()) {
          scheduleNextPoll(nextDelay);
        }
      })();
    }

    const unsubscribeVisibility = subscribeVisibilityChange((isVisible) => {
      if (!isVisible) {
        clearPollTimer();
        return;
      }
      if (cancelled) {
        return;
      }
      const cooldownRemaining = rateLimitCooldowns.getRemainingMs(CHART_COOLDOWN_KEY);
      if (cooldownRemaining > 0) {
        scheduleNextPoll(cooldownRemaining + VISIBILITY_RESUME_CHART_STAGGER_MS);
        return;
      }
      const elapsed = Date.now() - lastFetchedAtRef.current;
      if (elapsed >= CHART_POLL_INTERVAL_MS) {
        scheduleNextPoll(VISIBILITY_RESUME_CHART_STAGGER_MS);
      } else {
        scheduleNextPoll(
          Math.max(
            VISIBILITY_RESUME_CHART_STAGGER_MS,
            CHART_POLL_INTERVAL_MS - elapsed
          )
        );
      }
    });

    return () => {
      cancelled = true;
      clearPollTimer();
      unsubscribeVisibility();
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      if (pollAbortControllerRef.current) {
        pollAbortControllerRef.current.abort();
        pollAbortControllerRef.current = null;
      }
      isInitialLoadingRef.current = false;
      isPollingRef.current = false;
    };
  }, [currentRequestKey, sessionCacheKey, isAuthenticated, fetchCandles, clearPollTimer, interval, isIndex]);

  // Automatically recover a chart that failed transiently once backend readiness reports ready
  useEffect(() => {
    const prev = prevReadinessStatusRef.current;
    prevReadinessStatusRef.current = backendReadiness.status;
    if (
      backendReadiness.status === "ready" &&
      (prev === "connecting" || prev === "waking" || prev === "unavailable") &&
      error !== null &&
      errorWasTransientRef.current &&
      !loading &&
      isAuthenticated
    ) {
      void fetchCandles(false);
    }
  }, [backendReadiness.status, error, loading, isAuthenticated, fetchCandles]);

  const handleFitContent = () => {
    chartRef.current?.timeScale().fitContent();
  };

  const handleManualRetry = () => {
    if (retryCooldownSec > 0 || rateLimitCooldowns.isBlocked(CHART_COOLDOWN_KEY)) {
      return;
    }
    void fetchCandles(false);
  };

  return (
    <div className={`candlestick-chart-wrapper ${className}`}>
      {/* TIMEFRAME TOOLBAR & METADATA BAR */}
      <div className="chart-top-toolbar">
        <div className="toolbar-left-group">
          <span className="toolbar-label">
            <Timeline sx={{ fontSize: 18, mr: 0.5, verticalAlign: "middle" }} />
            Timeframe:
          </span>
          <div className="interval-pills" role="toolbar" aria-label="Timeframe intervals">
            {INTERVALS.map((tf) => (
              <button
                key={tf}
                type="button"
                className={`interval-pill ${interval === tf ? "active" : ""}`}
                onClick={() => onIntervalChange(tf)}
                aria-label={`Timeframe ${tf}`}
                aria-pressed={interval === tf}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn-fit-chart"
            onClick={handleFitContent}
            title="Reset chart zoom and fit to window"
            aria-label="Fit Chart"
          >
            <FitScreen sx={{ fontSize: 16, mr: 0.5, verticalAlign: "middle" }} />
            Fit
          </button>
        </div>

        <div className="toolbar-right-group">
          {loading && hasLoadedCandles && (
            <span className="chart-refreshing-chip" data-testid="chart-refreshing">
              {isBackendWaking && backendReadiness.message
                ? backendReadiness.message
                : "Refreshing..."}
            </span>
          )}
          {pollError && !isBackendWaking && (
            <span
              className="transient-warning-chip"
              title={`Live candle refresh warning: ${pollError}. Showing cached data.`}
            >
              <WarningAmber sx={{ fontSize: 13 }} /> Refresh glitch
            </span>
          )}
          <span className="simulated-badge-tag">
            SIMULATED MARKET DATA — NOT LIVE EXCHANGE DATA
          </span>
        </div>
      </div>

      {/* OHLC HOVER LEGEND OVERLAY */}
      {legend && (
        <div className="chart-legend-row" aria-label="Candlestick OHLC details">
          <span className="legend-item legend-time">{legend.timeStr}</span>
          <span className="legend-item">
            O: <strong className="legend-val">{legend.openStr}</strong>
          </span>
          <span className="legend-item">
            H: <strong className="legend-val">{legend.highStr}</strong>
          </span>
          <span className="legend-item">
            L: <strong className="legend-val">{legend.lowStr}</strong>
          </span>
          <span className="legend-item">
            C: <strong className="legend-val">{legend.closeStr}</strong>
          </span>
          <span
            className={`legend-item legend-chg ${
              legend.isPositive ? "up" : legend.isNegative ? "down" : "neutral"
            }`}
          >
            {legend.diffStr} ({legend.pctStr})
          </span>
        </div>
      )}

      {/* CHART CANVAS CONTAINER */}
      <div className="chart-canvas-viewport">
        <div
          ref={containerRef}
          className="chart-canvas-node"
          data-testid="candlestick-canvas-container"
        />

        {/* LOADING / WAKE-UP OVERLAY (only covers canvas when no candles are displayed yet) */}
        {((loading && !hasLoadedCandles) || (isBackendWaking && !hasLoadedCandles && isAuthenticated)) && (
          <div className="chart-status-overlay loading-overlay" data-testid="chart-loading">
            <div className="spinner-ring" />
            <p>
              {isBackendWaking && backendReadiness.message
                ? backendReadiness.message
                : `Loading ${instrumentSymbol} ${interval} simulated candles...`}
            </p>
          </div>
        )}

        {/* EMPTY DATA OVERLAY */}
        {!loading && !isBackendWaking && isEmpty && !hasLoadedCandles && (
          <div className="chart-status-overlay empty-overlay" data-testid="chart-empty">
            <p className="empty-title">No candle data available for this interval yet.</p>
            <p className="empty-sub">
              Wait for simulated market scheduler or select another interval.
            </p>
          </div>
        )}

        {/* ERROR OVERLAY (shown only after bounded recovery fails and no chart data is visible) */}
        {!loading && !isBackendWaking && error && !hasLoadedCandles && (
          <div className="chart-status-overlay error-overlay" data-testid="chart-error">
            <WarningAmber sx={{ fontSize: 32, color: "#f23645", mb: 1 }} />
            <p className="error-title">Failed to load chart data</p>
            <p className="error-message">{error}</p>
            <button
              type="button"
              className="btn-chart-retry"
              onClick={handleManualRetry}
              disabled={retryCooldownSec > 0}
            >
              <Refresh sx={{ fontSize: 16, mr: 0.5, verticalAlign: "middle" }} />
              {retryCooldownSec > 0 ? `Retry in ${retryCooldownSec}s` : "Retry"}
            </button>
          </div>
        )}

        {/* UNAUTHENTICATED OVERLAY */}
        {!isAuthenticated && (
          <div className="chart-status-overlay unauth-overlay" data-testid="chart-unauth">
            <p className="unauth-title">Authentication Required</p>
            <p className="unauth-sub">
              Sign in to view real-time candlestick charts and simulated trading feeds.
            </p>
          </div>
        )}
      </div>

      {/* FOOTER & TRADINGVIEW ATTRIBUTION */}
      <div className="chart-footer-row">
        <div className="footer-left">
          <span className="footer-session-text">
            Session: 09:15 - 15:30 IST • 24x7 Continuous Simulation
          </span>
        </div>
        <div className="footer-right chart-tv-attribution">
          <span>
            Simulated market data by NIVORA engine. Chart rendering by{" "}
            <a
              href="https://www.tradingview.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="tv-attribution-link"
            >
              TradingView Lightweight Charts™
            </a>
          </span>
        </div>
      </div>
    </div>
  );
};

export default CandlestickChart;
