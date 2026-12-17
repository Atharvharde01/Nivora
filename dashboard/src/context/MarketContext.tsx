/**
 * NIVORA Trading Platform — Market & Workspace Context
 * Manages the globally selected instrument (equity or synthetic index),
 * shared synthetic indices polling, expandable index constituents cache,
 * selected-equity quote polling with debounce & cancellation,
 * Page Visibility pausing, HTTP 429 Retry-After / exponential backoff,
 * and buy/sell order action window states.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { InstrumentsApi, MarketApi } from "../api/client";
import {
  InstrumentExchange,
  InstrumentQuote,
  InstrumentType,
  MarketIndexDetail,
  MarketIndexSummary,
  MarketIndexSymbol,
} from "../api/types";
import {
  computeBackoffDelayMs,
  extractHttpRetryInfo,
  isAbortError,
  isDocumentHidden,
  rateLimitCooldowns,
  subscribeVisibilityChange,
} from "../utils/requestControl";
import { useAuth } from "./AuthContext";

export const INDEX_POLL_INTERVAL_MS = 10000;
export const QUOTE_POLL_INTERVAL_MS = 10000;
export const QUOTE_SWITCH_DEBOUNCE_MS = 250;
export const VISIBILITY_RESUME_QUOTE_STAGGER_MS = 250;

const INDICES_COOLDOWN_KEY = "market:indices";
const QUOTE_COOLDOWN_KEY = "market:quote";

export interface SelectedInstrument {
  symbol: string;
  name: string;
  type: InstrumentType;
  exchange: InstrumentExchange;
  instrumentId?: string;
  // Index reference symbol if type === "index"
  indexSymbol?: MarketIndexSymbol;
  // Fallback quote metrics if available
  lastPricePaise?: number;
  previousClosePaise?: number;
  isTradable?: boolean;
}

export const DEFAULT_SELECTED_INSTRUMENT: SelectedInstrument = {
  symbol: "NIFTY 50",
  name: "NIFTY 50 Synthetic Index",
  type: "index",
  exchange: "NSE",
  indexSymbol: "NIFTY50",
};

function isSameSelectedInstrument(
  a: SelectedInstrument,
  b: SelectedInstrument
): boolean {
  if (a.type !== b.type) {
    return false;
  }
  if (a.type === "index") {
    const aSym =
      a.indexSymbol ||
      (a.symbol === "NIFTY 50" || a.symbol === "NIFTY50" ? "NIFTY50" : "SENSEX");
    const bSym =
      b.indexSymbol ||
      (b.symbol === "NIFTY 50" || b.symbol === "NIFTY50" ? "NIFTY50" : "SENSEX");
    return aSym === bSym;
  }
  return (
    Boolean(a.instrumentId && b.instrumentId && a.instrumentId === b.instrumentId) ||
    (a.symbol === b.symbol && a.exchange === b.exchange)
  );
}

export interface MarketContextType {
  selectedInstrument: SelectedInstrument;
  selectInstrument: (instrument: SelectedInstrument) => void;

  // Live Synthetic Indices
  indices: MarketIndexSummary[];
  indicesLoading: boolean;
  indicesError: string | null;
  refreshIndices: () => Promise<void>;

  // Expandable Index Constituents
  expandedIndices: Record<MarketIndexSymbol, boolean>;
  indexDetailsCache: Partial<Record<MarketIndexSymbol, MarketIndexDetail>>;
  indexDetailsLoading: Partial<Record<MarketIndexSymbol, boolean>>;
  indexDetailsError: Partial<Record<MarketIndexSymbol, string | null>>;
  toggleExpandIndex: (symbol: MarketIndexSymbol) => Promise<void>;

  // Selected Equity Live Quote
  selectedQuote: InstrumentQuote | null;
  selectedQuoteLoading: boolean;
  selectedQuoteError: string | null;
  refreshSelectedQuote: () => Promise<void>;

  // Buy/Sell Order Action Windows
  isBuyWindowOpen: boolean;
  isSellWindowOpen: boolean;
  actionInstrument: SelectedInstrument | null;
  openBuyWindow: (instrument?: SelectedInstrument) => void;
  openSellWindow: (instrument?: SelectedInstrument) => void;
  closeActionWindows: () => void;
}

export const MarketContext = createContext<MarketContextType>({
  selectedInstrument: DEFAULT_SELECTED_INSTRUMENT,
  selectInstrument: () => {},

  indices: [],
  indicesLoading: false,
  indicesError: null,
  refreshIndices: async () => {},

  expandedIndices: { NIFTY50: false, SENSEX: false },
  indexDetailsCache: {},
  indexDetailsLoading: {},
  indexDetailsError: {},
  toggleExpandIndex: async () => {},

  selectedQuote: null,
  selectedQuoteLoading: false,
  selectedQuoteError: null,
  refreshSelectedQuote: async () => {},

  isBuyWindowOpen: false,
  isSellWindowOpen: false,
  actionInstrument: null,
  openBuyWindow: () => {},
  openSellWindow: () => {},
  closeActionWindows: () => {},
});

export const MarketProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated, token } = useAuth();

  // Synchronous auth-session generation tracking to discard stale responses across sessions
  const authSessionGenRef = useRef<number>(0);
  const prevTokenRef = useRef<string | null>(token);
  if (prevTokenRef.current !== token) {
    prevTokenRef.current = token;
    authSessionGenRef.current += 1;
  }

  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Active Instrument Selection
  const [selectedInstrument, setSelectedInstrument] = useState<SelectedInstrument>(
    DEFAULT_SELECTED_INSTRUMENT
  );

  // Indices List State
  const [indices, setIndices] = useState<MarketIndexSummary[]>([]);
  const [indicesLoading, setIndicesLoading] = useState<boolean>(false);
  const [indicesError, setIndicesError] = useState<string | null>(null);

  // Concurrency, Abort, Timer & Backoff refs for Index Polling
  const isFetchingIndicesRef = useRef<boolean>(false);
  const indicesAbortRef = useRef<AbortController | null>(null);
  const indicesPollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const indicesFailCountRef = useRef<number>(0);
  const lastIndicesFetchAtRef = useRef<number>(0);

  // Index Constituents Cache & Expansion
  const [expandedIndices, setExpandedIndices] = useState<
    Record<MarketIndexSymbol, boolean>
  >({
    NIFTY50: false,
    SENSEX: false,
  });
  const [indexDetailsCache, setIndexDetailsCache] = useState<
    Partial<Record<MarketIndexSymbol, MarketIndexDetail>>
  >({});
  const [indexDetailsLoading, setIndexDetailsLoading] = useState<
    Partial<Record<MarketIndexSymbol, boolean>>
  >({});
  const [indexDetailsError, setIndexDetailsError] = useState<
    Partial<Record<MarketIndexSymbol, string | null>>
  >({});

  // Selected Equity Live Quote
  const [selectedQuote, setSelectedQuote] = useState<InstrumentQuote | null>(null);
  const [selectedQuoteLoading, setSelectedQuoteLoading] = useState<boolean>(false);
  const [selectedQuoteError, setSelectedQuoteError] = useState<string | null>(null);

  // Concurrency, Abort, Debounce, Timer & Backoff refs for Quote Polling
  const isFetchingQuoteRef = useRef<boolean>(false);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const quotePollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteFailCountRef = useRef<number>(0);
  const quoteRequestIdRef = useRef<number>(0);
  const lastQuoteFetchAtRef = useRef<number>(0);
  const lastQuoteSelectionAtRef = useRef<number>(0);

  // Buy/Sell Order Modal Windows
  const [isBuyWindowOpen, setIsBuyWindowOpen] = useState<boolean>(false);
  const [isSellWindowOpen, setIsSellWindowOpen] = useState<boolean>(false);
  const [actionInstrument, setActionInstrument] = useState<SelectedInstrument | null>(
    null
  );

  const clearIndicesTimer = useCallback(() => {
    if (indicesPollTimerRef.current) {
      clearTimeout(indicesPollTimerRef.current);
      indicesPollTimerRef.current = null;
    }
  }, []);

  const clearQuoteTimers = useCallback(() => {
    if (quotePollTimerRef.current) {
      clearTimeout(quotePollTimerRef.current);
      quotePollTimerRef.current = null;
    }
    if (quoteDebounceTimerRef.current) {
      clearTimeout(quoteDebounceTimerRef.current);
      quoteDebounceTimerRef.current = null;
    }
  }, []);

  // Reset session-scoped caches when authentication session transitions
  useEffect(() => {
    if (!isAuthenticated || !token) {
      clearIndicesTimer();
      clearQuoteTimers();
      indicesAbortRef.current?.abort();
      indicesAbortRef.current = null;
      quoteAbortRef.current?.abort();
      quoteAbortRef.current = null;
      isFetchingIndicesRef.current = false;
      isFetchingQuoteRef.current = false;
      indicesFailCountRef.current = 0;
      quoteFailCountRef.current = 0;
      setIndices([]);
      setIndicesError(null);
      setIndicesLoading(false);
      setSelectedQuote(null);
      setSelectedQuoteError(null);
      setSelectedQuoteLoading(false);
      setIndexDetailsCache({});
      setIndexDetailsError({});
      setIndexDetailsLoading({});
    }
  }, [isAuthenticated, token, clearIndicesTimer, clearQuoteTimers]);

  // ==================== INSTRUMENT SELECTION ====================

  const selectInstrument = useCallback((instrument: SelectedInstrument) => {
    setSelectedInstrument((prev) => {
      if (isSameSelectedInstrument(prev, instrument)) {
        return prev;
      }
      // Reset selected quote only when the selected instrument actually changes
      setSelectedQuote(null);
      setSelectedQuoteError(null);
      return instrument;
    });
  }, []);

  // ==================== INDICES FETCHING & SHARED POLLING ====================

  const runIndicesFetch = useCallback(async (): Promise<number> => {
    const sessionGen = authSessionGenRef.current;

    if (!isAuthenticated || !token) {
      if (isMountedRef.current) {
        setIndices([]);
        setIndicesError(null);
        setIndicesLoading(false);
      }
      return INDEX_POLL_INTERVAL_MS;
    }

    // Respect active HTTP 429 cooldown
    const remainingCooldown = rateLimitCooldowns.getRemainingMs(INDICES_COOLDOWN_KEY);
    if (remainingCooldown > 0) {
      return remainingCooldown;
    }

    if (isFetchingIndicesRef.current) {
      return INDEX_POLL_INTERVAL_MS;
    }

    isFetchingIndicesRef.current = true;
    const controller = new AbortController();
    indicesAbortRef.current = controller;

    setIndices((prev) => {
      if (prev.length === 0 && isMountedRef.current) {
        setIndicesLoading(true);
      }
      return prev;
    });

    let nextDelayMs = INDEX_POLL_INTERVAL_MS;

    try {
      const response = await MarketApi.getIndices({ signal: controller.signal });

      if (
        !isMountedRef.current ||
        authSessionGenRef.current !== sessionGen
      ) {
        return INDEX_POLL_INTERVAL_MS;
      }

      if (response.success && response.data?.items) {
        setIndices(response.data.items);
        setIndicesError(null);
        indicesFailCountRef.current = 0;
        lastIndicesFetchAtRef.current = Date.now();
        rateLimitCooldowns.clear(INDICES_COOLDOWN_KEY);
      }
    } catch (err: unknown) {
      if (
        isAbortError(err) ||
        !isMountedRef.current ||
        authSessionGenRef.current !== sessionGen
      ) {
        return INDEX_POLL_INTERVAL_MS;
      }

      const retryInfo = extractHttpRetryInfo(err, "Failed to load market indices");
      setIndicesError(retryInfo.message);

      if (retryInfo.isRateLimited || retryInfo.isServerError) {
        indicesFailCountRef.current += 1;
        const backoffMs = computeBackoffDelayMs(indicesFailCountRef.current, {
          retryAfterMs: retryInfo.retryAfterMs,
          baseDelayMs: INDEX_POLL_INTERVAL_MS,
          maxDelayMs: 60000,
        });
        if (retryInfo.isRateLimited) {
          rateLimitCooldowns.setCooldown(INDICES_COOLDOWN_KEY, backoffMs);
        }
        nextDelayMs = Math.max(INDEX_POLL_INTERVAL_MS, backoffMs);
      }
    } finally {
      if (indicesAbortRef.current === controller) {
        indicesAbortRef.current = null;
      }
      isFetchingIndicesRef.current = false;
      if (isMountedRef.current && authSessionGenRef.current === sessionGen) {
        setIndicesLoading(false);
      }
    }

    return nextDelayMs;
  }, [isAuthenticated, token]);

  const refreshIndices = useCallback(async () => {
    await runIndicesFetch();
  }, [runIndicesFetch]);

  // Single shared chained setTimeout polling loop for indices with Page Visibility pausing
  useEffect(() => {
    clearIndicesTimer();
    if (!isAuthenticated || !token) {
      return;
    }

    let cancelled = false;

    const scheduleNext = (delayMs: number) => {
      clearIndicesTimer();
      if (cancelled || isDocumentHidden()) {
        return;
      }
      indicesPollTimerRef.current = setTimeout(async () => {
        if (cancelled || isDocumentHidden()) {
          return;
        }
        const nextDelay = await runIndicesFetch();
        if (!cancelled && !isDocumentHidden()) {
          scheduleNext(nextDelay);
        }
      }, delayMs);
    };

    const kickOff = async () => {
      if (isDocumentHidden()) {
        return;
      }
      const nextDelay = await runIndicesFetch();
      if (!cancelled && !isDocumentHidden()) {
        scheduleNext(nextDelay);
      }
    };

    void kickOff();

    const unsubscribeVisibility = subscribeVisibilityChange((isVisible) => {
      if (!isVisible) {
        clearIndicesTimer();
        return;
      }
      if (cancelled) {
        return;
      }
      const cooldownRemaining = rateLimitCooldowns.getRemainingMs(INDICES_COOLDOWN_KEY);
      if (cooldownRemaining > 0) {
        scheduleNext(cooldownRemaining);
        return;
      }
      const elapsed = Date.now() - lastIndicesFetchAtRef.current;
      if (elapsed >= INDEX_POLL_INTERVAL_MS) {
        void kickOff();
      } else {
        scheduleNext(Math.max(1000, INDEX_POLL_INTERVAL_MS - elapsed));
      }
    });

    return () => {
      cancelled = true;
      clearIndicesTimer();
      unsubscribeVisibility();
      indicesAbortRef.current?.abort();
      indicesAbortRef.current = null;
    };
  }, [isAuthenticated, token, runIndicesFetch, clearIndicesTimer]);

  // ==================== CONSTITUENTS EXPANSION ====================

  const toggleExpandIndex = useCallback(
    async (symbol: MarketIndexSymbol) => {
      const isCurrentlyExpanded = Boolean(expandedIndices[symbol]);

      if (isCurrentlyExpanded) {
        setExpandedIndices((prev) => ({ ...prev, [symbol]: false }));
        return;
      }

      setExpandedIndices((prev) => ({ ...prev, [symbol]: true }));

      // If already cached, do not re-fetch
      if (indexDetailsCache[symbol]) {
        return;
      }

      const sessionGen = authSessionGenRef.current;
      setIndexDetailsLoading((prev) => ({ ...prev, [symbol]: true }));
      setIndexDetailsError((prev) => ({ ...prev, [symbol]: null }));

      try {
        const response = await MarketApi.getIndex(symbol);
        if (!isMountedRef.current || authSessionGenRef.current !== sessionGen) {
          return;
        }
        if (response.success && response.data && response.data.index) {
          setIndexDetailsCache((prev) => ({
            ...prev,
            [symbol]: response.data!.index,
          }));
        } else {
          setIndexDetailsError((prev) => ({
            ...prev,
            [symbol]: "Index constituents unavailable.",
          }));
        }
      } catch (err: unknown) {
        if (
          isAbortError(err) ||
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen
        ) {
          return;
        }
        const retryInfo = extractHttpRetryInfo(err, "Failed to load constituents.");
        setIndexDetailsError((prev) => ({
          ...prev,
          [symbol]: retryInfo.message,
        }));
      } finally {
        if (isMountedRef.current && authSessionGenRef.current === sessionGen) {
          setIndexDetailsLoading((prev) => ({ ...prev, [symbol]: false }));
        }
      }
    },
    [expandedIndices, indexDetailsCache]
  );

  // ==================== SELECTED EQUITY QUOTE POLLING ====================

  const selectedInstrumentId =
    selectedInstrument.type === "equity" ? selectedInstrument.instrumentId : undefined;

  const runSelectedQuoteFetch = useCallback(
    async (targetInstrumentId: string): Promise<number> => {
      const sessionGen = authSessionGenRef.current;

      if (!isAuthenticated || !token || !targetInstrumentId) {
        if (isMountedRef.current) {
          setSelectedQuote(null);
          setSelectedQuoteError(null);
          setSelectedQuoteLoading(false);
        }
        return QUOTE_POLL_INTERVAL_MS;
      }

      const remainingCooldown = rateLimitCooldowns.getRemainingMs(QUOTE_COOLDOWN_KEY);
      if (remainingCooldown > 0) {
        return remainingCooldown;
      }

      if (isFetchingQuoteRef.current) {
        return QUOTE_POLL_INTERVAL_MS;
      }

      const requestId = ++quoteRequestIdRef.current;
      isFetchingQuoteRef.current = true;
      const controller = new AbortController();
      quoteAbortRef.current = controller;

      setSelectedQuote((prev) => {
        if (!prev && isMountedRef.current) {
          setSelectedQuoteLoading(true);
        }
        return prev;
      });

      let nextDelayMs = QUOTE_POLL_INTERVAL_MS;

      try {
        const response = await InstrumentsApi.getQuote(targetInstrumentId, {
          signal: controller.signal,
        });

        if (
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          quoteRequestIdRef.current !== requestId
        ) {
          return QUOTE_POLL_INTERVAL_MS;
        }

        if (response.success && response.data && response.data.quote) {
          setSelectedQuote(response.data.quote);
          setSelectedQuoteError(null);
          quoteFailCountRef.current = 0;
          lastQuoteFetchAtRef.current = Date.now();
          rateLimitCooldowns.clear(QUOTE_COOLDOWN_KEY);
        }
      } catch (err: unknown) {
        if (
          isAbortError(err) ||
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          quoteRequestIdRef.current !== requestId
        ) {
          return QUOTE_POLL_INTERVAL_MS;
        }

        const retryInfo = extractHttpRetryInfo(
          err,
          "Failed to load instrument quote"
        );
        setSelectedQuoteError(retryInfo.message);

        if (retryInfo.isRateLimited || retryInfo.isServerError) {
          quoteFailCountRef.current += 1;
          const backoffMs = computeBackoffDelayMs(quoteFailCountRef.current, {
            retryAfterMs: retryInfo.retryAfterMs,
            baseDelayMs: QUOTE_POLL_INTERVAL_MS,
            maxDelayMs: 60000,
          });
          if (retryInfo.isRateLimited) {
            rateLimitCooldowns.setCooldown(QUOTE_COOLDOWN_KEY, backoffMs);
          }
          nextDelayMs = Math.max(QUOTE_POLL_INTERVAL_MS, backoffMs);
        }
      } finally {
        if (quoteAbortRef.current === controller) {
          quoteAbortRef.current = null;
        }
        if (quoteRequestIdRef.current === requestId) {
          isFetchingQuoteRef.current = false;
          if (isMountedRef.current && authSessionGenRef.current === sessionGen) {
            setSelectedQuoteLoading(false);
          }
        }
      }

      return nextDelayMs;
    },
    [isAuthenticated, token]
  );

  const refreshSelectedQuote = useCallback(async () => {
    if (!selectedInstrumentId) {
      setSelectedQuote(null);
      setSelectedQuoteError(null);
      return;
    }
    await runSelectedQuoteFetch(selectedInstrumentId);
  }, [selectedInstrumentId, runSelectedQuoteFetch]);

  // Controlled quote polling with leading-edge debounce, abort on switch, visibility pause & backoff
  useEffect(() => {
    clearQuoteTimers();
    // Immediately abort any obsolete quote request from a previous instrument
    if (quoteAbortRef.current) {
      quoteAbortRef.current.abort();
      quoteAbortRef.current = null;
    }
    quoteRequestIdRef.current += 1;
    isFetchingQuoteRef.current = false;
    quoteFailCountRef.current = 0;

    if (!selectedInstrumentId || !isAuthenticated || !token) {
      setSelectedQuote(null);
      setSelectedQuoteError(null);
      setSelectedQuoteLoading(false);
      return;
    }

    let cancelled = false;
    const targetId = selectedInstrumentId;

    const scheduleNext = (delayMs: number) => {
      if (quotePollTimerRef.current) {
        clearTimeout(quotePollTimerRef.current);
        quotePollTimerRef.current = null;
      }
      if (cancelled || isDocumentHidden()) {
        return;
      }
      quotePollTimerRef.current = setTimeout(async () => {
        if (cancelled || isDocumentHidden()) {
          return;
        }
        const nextDelay = await runSelectedQuoteFetch(targetId);
        if (!cancelled && !isDocumentHidden()) {
          scheduleNext(nextDelay);
        }
      }, delayMs);
    };

    const startFetchCycle = async () => {
      if (cancelled || isDocumentHidden()) {
        return;
      }
      const nextDelay = await runSelectedQuoteFetch(targetId);
      if (!cancelled && !isDocumentHidden()) {
        scheduleNext(nextDelay);
      }
    };

    // Leading-edge debounce: first selection fires immediately; rapid switches within 250ms coalesce
    const now = Date.now();
    const isRapidSwitch =
      lastQuoteSelectionAtRef.current > 0 &&
      now - lastQuoteSelectionAtRef.current < QUOTE_SWITCH_DEBOUNCE_MS;
    lastQuoteSelectionAtRef.current = now;

    if (isRapidSwitch) {
      quoteDebounceTimerRef.current = setTimeout(() => {
        quoteDebounceTimerRef.current = null;
        void startFetchCycle();
      }, QUOTE_SWITCH_DEBOUNCE_MS);
    } else {
      void startFetchCycle();
    }

    const unsubscribeVisibility = subscribeVisibilityChange((isVisible) => {
      if (!isVisible) {
        clearQuoteTimers();
        return;
      }
      if (cancelled) {
        return;
      }
      const cooldownRemaining = rateLimitCooldowns.getRemainingMs(QUOTE_COOLDOWN_KEY);
      if (cooldownRemaining > 0) {
        scheduleNext(cooldownRemaining + VISIBILITY_RESUME_QUOTE_STAGGER_MS);
        return;
      }
      const elapsed = Date.now() - lastQuoteFetchAtRef.current;
      if (elapsed >= QUOTE_POLL_INTERVAL_MS) {
        // Stagger quote return refresh slightly after indices to avoid a simultaneous burst
        scheduleNext(VISIBILITY_RESUME_QUOTE_STAGGER_MS);
      } else {
        scheduleNext(
          Math.max(
            VISIBILITY_RESUME_QUOTE_STAGGER_MS,
            QUOTE_POLL_INTERVAL_MS - elapsed
          )
        );
      }
    });

    return () => {
      cancelled = true;
      clearQuoteTimers();
      unsubscribeVisibility();
      if (quoteAbortRef.current) {
        quoteAbortRef.current.abort();
        quoteAbortRef.current = null;
      }
    };
  }, [selectedInstrumentId, isAuthenticated, token, runSelectedQuoteFetch, clearQuoteTimers]);

  // ==================== ORDER ACTION WINDOWS ====================

  const openBuyWindow = useCallback(
    (instrument?: SelectedInstrument) => {
      setActionInstrument(instrument || selectedInstrument);
      setIsSellWindowOpen(false);
      setIsBuyWindowOpen(true);
    },
    [selectedInstrument]
  );

  const openSellWindow = useCallback(
    (instrument?: SelectedInstrument) => {
      setActionInstrument(instrument || selectedInstrument);
      setIsBuyWindowOpen(false);
      setIsSellWindowOpen(true);
    },
    [selectedInstrument]
  );

  const closeActionWindows = useCallback(() => {
    setIsBuyWindowOpen(false);
    setIsSellWindowOpen(false);
    setActionInstrument(null);
  }, []);

  const value = useMemo<MarketContextType>(
    () => ({
      selectedInstrument,
      selectInstrument,

      indices,
      indicesLoading,
      indicesError,
      refreshIndices,

      expandedIndices,
      indexDetailsCache,
      indexDetailsLoading,
      indexDetailsError,
      toggleExpandIndex,

      selectedQuote,
      selectedQuoteLoading,
      selectedQuoteError,
      refreshSelectedQuote,

      isBuyWindowOpen,
      isSellWindowOpen,
      actionInstrument,
      openBuyWindow,
      openSellWindow,
      closeActionWindows,
    }),
    [
      selectedInstrument,
      selectInstrument,

      indices,
      indicesLoading,
      indicesError,
      refreshIndices,

      expandedIndices,
      indexDetailsCache,
      indexDetailsLoading,
      indexDetailsError,
      toggleExpandIndex,

      selectedQuote,
      selectedQuoteLoading,
      selectedQuoteError,
      refreshSelectedQuote,

      isBuyWindowOpen,
      isSellWindowOpen,
      actionInstrument,
      openBuyWindow,
      openSellWindow,
      closeActionWindows,
    ]
  );

  return <MarketContext.Provider value={value}>{children}</MarketContext.Provider>;
};

export function useMarket(): MarketContextType {
  const context = useContext(MarketContext);
  if (!context) {
    throw new Error("useMarket must be used within a MarketProvider");
  }
  return context;
}

export default MarketContext;
