/**
 * NIVORA Trading Platform — Trades View
 * Displays executed trades retrieved from backend GET /api/v1/trades.
 * Uses request-generation and authentication session tracking to eliminate stale fetch races,
 * immediately isolates trade records on user transitions, and refreshes automatically after order fills.
 */

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  isTransientTransportOrGatewayError,
  TradesApi,
} from "../api/client";
import {
  TradeDto,
  TradesListResult,
  formatRupees,
  paiseToRupees,
} from "../api/types";
import { useAuth } from "../context/AuthContext";
import { usePortfolio } from "../context/PortfolioContext";
import {
  isBackendUnavailableError,
  useBackendReadiness,
} from "../utils/backendReadiness";
import {
  computeBackoffDelayMs,
  extractHttpRetryInfo,
  isAbortError,
  rateLimitCooldowns,
} from "../utils/requestControl";
import { SwapHoriz, Refresh } from "@mui/icons-material";

const TRADES_COOLDOWN_KEY = "trades:list";
export const TRADES_PAGE_SIZE = 20;
const SKELETON_ROWS = [0, 1, 2, 3, 4];

export const TradesView: React.FC = () => {
  const { isAuthenticated, token, user } = useAuth();
  const { ordersRefreshKey } = usePortfolio();
  const backendReadiness = useBackendReadiness();
  const isBackendWaking =
    backendReadiness.status === "connecting" ||
    backendReadiness.status === "waking";

  // Synchronous auth-session generation tracking keyed by user ID when available
  // so silent JWT access-token rotation does not wipe loaded rows, while still
  // isolating distinct users and token-only test harnesses.
  const isCurrentSessionActive = isAuthenticated && Boolean(token);
  const sessionIdentity = !isCurrentSessionActive
    ? "anon"
    : user?.id
    ? `uid:${user.id}`
    : `tok:${token}`;

  const authSessionGenRef = useRef<number>(0);
  const prevSessionIdentityRef = useRef<string>(sessionIdentity);

  if (prevSessionIdentityRef.current !== sessionIdentity) {
    prevSessionIdentityRef.current = sessionIdentity;
    authSessionGenRef.current += 1;
  }

  const isMountedRef = useRef<boolean>(true);
  const tradesRequestIdRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const errorWasTransientRef = useRef<boolean>(false);
  const prevReadinessStatusRef = useRef(backendReadiness.status);
  const prevRefreshKeyRef = useRef<number>(ordersRefreshKey);

  // Session-scoped Trades & Pagination State
  const [pageState, setPageState] = useState<{
    page: number;
    sessionGen: number;
  }>({ page: 1, sessionGen: 0 });

  const [tradesState, setTradesState] = useState<{
    items: TradeDto[];
    pagination: TradesListResult["pagination"] | null;
    sessionGen: number;
  }>({ items: [], pagination: null, sessionGen: 0 });

  const [loadingState, setLoadingState] = useState<{
    loading: boolean;
    sessionGen: number;
    requestId: number;
  }>({ loading: false, sessionGen: 0, requestId: 0 });

  const [errorState, setErrorState] = useState<{
    error: string | null;
    sessionGen: number;
  }>({ error: null, sessionGen: 0 });

  const [retryBlockedUntilMs, setRetryBlockedUntilMs] = useState<number | null>(null);
  const [retryCooldownSec, setRetryCooldownSec] = useState<number>(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!retryBlockedUntilMs) {
      setRetryCooldownSec(0);
      return;
    }
    const tick = () => {
      const remaining = retryBlockedUntilMs - Date.now();
      if (remaining <= 0) {
        setRetryBlockedUntilMs(null);
        setRetryCooldownSec(0);
      } else {
        setRetryCooldownSec(Math.ceil(remaining / 1000));
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [retryBlockedUntilMs]);

  // Synchronously derived states: immediately empty when session does not match
  const activeSessionGen = authSessionGenRef.current;

  const currentPage =
    isCurrentSessionActive && pageState.sessionGen === activeSessionGen
      ? pageState.page
      : 1;

  const trades =
    isCurrentSessionActive && tradesState.sessionGen === activeSessionGen
      ? tradesState.items
      : [];

  const pagination =
    isCurrentSessionActive && tradesState.sessionGen === activeSessionGen
      ? tradesState.pagination
      : null;

  const totalTradesCount = pagination?.total ?? trades.length;

  const loading =
    isCurrentSessionActive &&
    loadingState.sessionGen === activeSessionGen &&
    loadingState.requestId === tradesRequestIdRef.current
      ? loadingState.loading
      : false;

  const error =
    isCurrentSessionActive && errorState.sessionGen === activeSessionGen
      ? errorState.error
      : null;

  const fetchTrades = useCallback(
    async (targetPage: number = 1) => {
      const sessionGen = authSessionGenRef.current;

      if (!isCurrentSessionActive) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setTradesState({ items: [], pagination: null, sessionGen });
        setErrorState({ error: null, sessionGen });
        setLoadingState({ loading: false, sessionGen, requestId: 0 });
        return;
      }

      if (rateLimitCooldowns.isBlocked(TRADES_COOLDOWN_KEY)) {
        const until = rateLimitCooldowns.getBlockedUntil(TRADES_COOLDOWN_KEY);
        if (isMountedRef.current && until) {
          setRetryBlockedUntilMs(until);
        }
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const requestId = ++tradesRequestIdRef.current;
      errorWasTransientRef.current = false;

      if (isMountedRef.current) {
        setLoadingState({ loading: true, sessionGen, requestId });
        setErrorState({ error: null, sessionGen });
      }

      try {
        const res = await TradesApi.getTrades(
          { page: targetPage, limit: TRADES_PAGE_SIZE },
          { signal: controller.signal }
        );

        if (
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          tradesRequestIdRef.current !== requestId
        ) {
          return;
        }

        if (res.success && res.data?.items) {
          rateLimitCooldowns.clear(TRADES_COOLDOWN_KEY);
          setRetryBlockedUntilMs(null);
          errorWasTransientRef.current = false;
          setTradesState({
            items: res.data.items,
            pagination: res.data.pagination ?? null,
            sessionGen,
          });
          setErrorState({ error: null, sessionGen });
        } else {
          const errorMsg =
            typeof res.error === "object" && res.error !== null && "message" in res.error
              ? String((res.error as { message: unknown }).message)
              : typeof res.error === "string"
              ? res.error
              : "Failed to load trades.";
          setErrorState({ error: errorMsg, sessionGen });
        }
      } catch (err: unknown) {
        if (
          isAbortError(err) ||
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          tradesRequestIdRef.current !== requestId
        ) {
          return;
        }
        const retryInfo = extractHttpRetryInfo(err, "Failed to load trades.");
        errorWasTransientRef.current =
          retryInfo.isServerError ||
          isBackendUnavailableError(err) ||
          isTransientTransportOrGatewayError(err);
        if (retryInfo.isRateLimited) {
          const delayMs = computeBackoffDelayMs(1, {
            retryAfterMs: retryInfo.retryAfterMs,
            baseDelayMs: 5000,
            maxDelayMs: 60000,
          });
          const until = rateLimitCooldowns.setCooldown(TRADES_COOLDOWN_KEY, delayMs);
          setRetryBlockedUntilMs(until);
        }
        setErrorState({
          error: retryInfo.message,
          sessionGen,
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (
          isMountedRef.current &&
          authSessionGenRef.current === sessionGen &&
          tradesRequestIdRef.current === requestId
        ) {
          setLoadingState({ loading: false, sessionGen, requestId });
        }
      }
    },
    [isCurrentSessionActive, sessionIdentity] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    const refreshTriggered = prevRefreshKeyRef.current !== ordersRefreshKey;
    prevRefreshKeyRef.current = ordersRefreshKey;
    if (refreshTriggered && currentPage !== 1) {
      setPageState({ page: 1, sessionGen: authSessionGenRef.current });
      return;
    }
    void fetchTrades(currentPage);
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [fetchTrades, currentPage, ordersRefreshKey]);

  // Automatically recover after a transient cold-start failure once readiness reports ready
  useEffect(() => {
    const prev = prevReadinessStatusRef.current;
    prevReadinessStatusRef.current = backendReadiness.status;
    if (
      backendReadiness.status === "ready" &&
      (prev === "connecting" || prev === "waking" || prev === "unavailable") &&
      error !== null &&
      errorWasTransientRef.current &&
      !loading &&
      isCurrentSessionActive
    ) {
      void fetchTrades(currentPage);
    }
  }, [
    backendReadiness.status,
    error,
    loading,
    isCurrentSessionActive,
    fetchTrades,
    currentPage,
  ]);

  const handleRefresh = () => {
    void fetchTrades(currentPage);
  };

  const handlePageChange = (nextPage: number) => {
    const maxPage = pagination?.totalPages ?? 1;
    if (nextPage < 1 || nextPage > maxPage || nextPage === currentPage || loading) {
      return;
    }
    setPageState({ page: nextPage, sessionGen: authSessionGenRef.current });
  };

  const showInitialSkeleton = loading && trades.length === 0;
  const showInlineRefresh = loading && trades.length > 0;
  const loadingMessage =
    isBackendWaking && backendReadiness.message
      ? backendReadiness.message
      : "Loading trades...";
  const totalPages = Math.max(1, pagination?.totalPages ?? 1);
  const pageStart = trades.length > 0 ? (currentPage - 1) * TRADES_PAGE_SIZE + 1 : 0;
  const pageEnd =
    trades.length > 0
      ? Math.min(totalTradesCount, pageStart + trades.length - 1)
      : 0;

  return (
    <div className="view-container">
      <div className="view-header">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="view-title">Trades ({totalTradesCount})</h2>
            <p className="view-subtitle">Executed order fills and realized financial logs</p>
          </div>
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-grey"
              onClick={handleRefresh}
              disabled={loading || retryCooldownSec > 0}
              title={
                retryCooldownSec > 0
                  ? `Rate limited — wait ${retryCooldownSec}s`
                  : "Refresh trade history"
              }
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <Refresh sx={{ fontSize: 16 }} />
              {retryCooldownSec > 0 ? `Retry in ${retryCooldownSec}s` : "Refresh"}
            </button>
          )}
        </div>
      </div>

      {showInitialSkeleton && (
        <div
          className="table-skeleton-card"
          role="status"
          aria-busy="true"
          data-testid="trades-skeleton"
        >
          <div className="table-skeleton-header">
            <span className="spinner-ring spinner-ring-sm" aria-hidden="true" />
            <span>{loadingMessage}</span>
          </div>
          {SKELETON_ROWS.map((row) => (
            <div key={row} className="table-skeleton-row">
              <span className="skeleton-bar skeleton-w-md" />
              <span className="skeleton-bar skeleton-w-sm" />
              <span className="skeleton-bar skeleton-w-xs" />
              <span className="skeleton-bar skeleton-w-sm" />
              <span className="skeleton-bar skeleton-w-md" />
            </div>
          ))}
        </div>
      )}

      {error && !loading && (
        <div className="error-state-card error-state-card-row" role="alert">
          <p style={{ margin: 0 }}>
            <strong>Error loading trades:</strong> {error}
          </p>
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-grey"
              onClick={handleRefresh}
              disabled={retryCooldownSec > 0}
              data-testid="trades-retry-button"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {!loading && !error && trades.length === 0 ? (
        <div className="empty-state-card">
          <SwapHoriz className="empty-state-icon" sx={{ fontSize: 48, color: "#94a3b8" }} />
          <h3>No Trades Recorded</h3>
          <p>
            {isAuthenticated
              ? "No trades executed for this account today."
              : "Session token required to view trade executions."}
          </p>
        </div>
      ) : (
        trades.length > 0 && (
          <div className={`order-table-container ${showInlineRefresh ? "table-refreshing" : ""}`}>
            {showInlineRefresh && (
              <div className="table-refreshing-bar" role="status" data-testid="trades-refreshing">
                <span className="spinner-ring spinner-ring-sm" aria-hidden="true" />
                <span>
                  {isBackendWaking && backendReadiness.message
                    ? backendReadiness.message
                    : "Refreshing trades..."}
                </span>
              </div>
            )}
            <table className="nivora-table">
              <thead>
                <tr>
                  <th>Execution Time</th>
                  <th>Instrument</th>
                  <th>Exchange</th>
                  <th>Side</th>
                  <th>Qty.</th>
                  <th>Fill Price</th>
                  <th>Total Value</th>
                  <th>Realized P&L</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((trade) => {
                  const isBuy = trade.side === "BUY";
                  const pnlRupees = paiseToRupees(trade.realizedPnlPaise);
                  const fillPriceRupees = paiseToRupees(trade.executionPricePaise);
                  const totalValRupees = paiseToRupees(trade.totalValuePaise);
                  const timeStr = new Date(trade.executedAt).toLocaleTimeString("en-IN", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  });

                  return (
                    <tr key={trade._id}>
                      <td className="cell-muted">{timeStr}</td>
                      <td className="cell-bold">{trade.symbol}</td>
                      <td>{trade.exchange}</td>
                      <td>
                        <span className={`pill-badge ${isBuy ? "pill-buy" : "pill-sell"}`}>
                          {trade.side}
                        </span>
                      </td>
                      <td>{trade.quantity}</td>
                      <td>₹{formatRupees(fillPriceRupees)}</td>
                      <td>₹{formatRupees(totalValRupees)}</td>
                      <td className={pnlRupees >= 0 ? "profit" : "loss"}>
                        {pnlRupees !== 0
                          ? `${pnlRupees > 0 ? "+" : ""}₹${formatRupees(pnlRupees)}`
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {totalPages > 1 && (
              <div className="table-pagination-bar" data-testid="trades-pagination">
                <span className="table-pagination-info">
                  Showing {pageStart}–{pageEnd} of {totalTradesCount}
                </span>
                <div className="table-pagination-actions">
                  <button
                    type="button"
                    className="btn btn-grey"
                    onClick={() => handlePageChange(currentPage - 1)}
                    disabled={loading || currentPage <= 1}
                  >
                    Previous
                  </button>
                  <span className="table-pagination-page">
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-grey"
                    onClick={() => handlePageChange(currentPage + 1)}
                    disabled={loading || currentPage >= totalPages}
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
};

export default TradesView;
