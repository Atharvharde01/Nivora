/**
 * NIVORA Trading Platform — Orders View
 * Displays user order history retrieved from backend /api/v1/orders.
 * Uses request-generation and authentication session tracking to eliminate stale fetch races,
 * displays statuses accurately (RECEIVED, EXECUTED, REJECTED),
 * and surfaces server rejection reasons.
 */

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  isTransientTransportOrGatewayError,
  OrdersApi,
} from "../api/client";
import {
  OrderDto,
  OrdersListResult,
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
import { ReceiptLong, Refresh } from "@mui/icons-material";

const ORDERS_COOLDOWN_KEY = "orders:list";
export const ORDERS_PAGE_SIZE = 20;
const SKELETON_ROWS = [0, 1, 2, 3, 4];

export const Orders: React.FC = () => {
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
  const ordersRequestIdRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const errorWasTransientRef = useRef<boolean>(false);
  const prevReadinessStatusRef = useRef(backendReadiness.status);
  const prevRefreshKeyRef = useRef<number>(ordersRefreshKey);

  // Session-scoped Orders & Pagination State
  const [pageState, setPageState] = useState<{
    page: number;
    sessionGen: number;
  }>({ page: 1, sessionGen: 0 });

  const [ordersState, setOrdersState] = useState<{
    items: OrderDto[];
    pagination: OrdersListResult["pagination"] | null;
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

  // Synchronously derived states: immediately null/empty when session does not match
  const activeSessionGen = authSessionGenRef.current;

  const currentPage =
    isCurrentSessionActive && pageState.sessionGen === activeSessionGen
      ? pageState.page
      : 1;

  const orders =
    isCurrentSessionActive && ordersState.sessionGen === activeSessionGen
      ? ordersState.items
      : [];

  const pagination =
    isCurrentSessionActive && ordersState.sessionGen === activeSessionGen
      ? ordersState.pagination
      : null;

  const totalOrdersCount = pagination?.total ?? orders.length;

  const loading =
    isCurrentSessionActive &&
    loadingState.sessionGen === activeSessionGen &&
    loadingState.requestId === ordersRequestIdRef.current
      ? loadingState.loading
      : false;

  const error =
    isCurrentSessionActive && errorState.sessionGen === activeSessionGen
      ? errorState.error
      : null;

  const fetchOrders = useCallback(
    async (targetPage: number = 1) => {
      const sessionGen = authSessionGenRef.current;

      if (!isCurrentSessionActive) {
        abortControllerRef.current?.abort();
        abortControllerRef.current = null;
        setOrdersState({ items: [], pagination: null, sessionGen });
        setErrorState({ error: null, sessionGen });
        setLoadingState({ loading: false, sessionGen, requestId: 0 });
        return;
      }

      const remainingCooldown = rateLimitCooldowns.getRemainingMs(ORDERS_COOLDOWN_KEY);
      if (remainingCooldown > 0) {
        const until = rateLimitCooldowns.getBlockedUntil(ORDERS_COOLDOWN_KEY);
        if (isMountedRef.current && until) {
          setRetryBlockedUntilMs(until);
        }
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const requestId = ++ordersRequestIdRef.current;
      errorWasTransientRef.current = false;

      if (isMountedRef.current) {
        setLoadingState({ loading: true, sessionGen, requestId });
        setErrorState({ error: null, sessionGen });
      }

      try {
        const res = await OrdersApi.getOrders(
          { page: targetPage, limit: ORDERS_PAGE_SIZE },
          { signal: controller.signal }
        );

        // Guard: Discard responses whose session generation is no longer active,
        // or if superseded by a newer request in the same session
        if (
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          ordersRequestIdRef.current !== requestId
        ) {
          return;
        }

        if (res.success && res.data?.items) {
          rateLimitCooldowns.clear(ORDERS_COOLDOWN_KEY);
          setRetryBlockedUntilMs(null);
          errorWasTransientRef.current = false;
          setOrdersState({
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
              : "Failed to load orders.";
          setErrorState({ error: errorMsg, sessionGen });
        }
      } catch (err: unknown) {
        if (
          isAbortError(err) ||
          !isMountedRef.current ||
          authSessionGenRef.current !== sessionGen ||
          ordersRequestIdRef.current !== requestId
        ) {
          return;
        }
        const retryInfo = extractHttpRetryInfo(err, "Failed to load orders.");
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
          const until = rateLimitCooldowns.setCooldown(ORDERS_COOLDOWN_KEY, delayMs);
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
          ordersRequestIdRef.current === requestId
        ) {
          setLoadingState({ loading: false, sessionGen, requestId });
        }
      }
    },
    [isCurrentSessionActive, sessionIdentity] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Refetch when authentication, page, or order-mutation refresh signal changes
  useEffect(() => {
    const refreshTriggered = prevRefreshKeyRef.current !== ordersRefreshKey;
    prevRefreshKeyRef.current = ordersRefreshKey;
    if (refreshTriggered && currentPage !== 1) {
      setPageState({ page: 1, sessionGen: authSessionGenRef.current });
      return;
    }
    void fetchOrders(currentPage);
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [fetchOrders, currentPage, ordersRefreshKey]);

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
      void fetchOrders(currentPage);
    }
  }, [
    backendReadiness.status,
    error,
    loading,
    isCurrentSessionActive,
    fetchOrders,
    currentPage,
  ]);

  const handleRefresh = () => {
    void fetchOrders(currentPage);
  };

  const handlePageChange = (nextPage: number) => {
    const maxPage = pagination?.totalPages ?? 1;
    if (nextPage < 1 || nextPage > maxPage || nextPage === currentPage || loading) {
      return;
    }
    setPageState({ page: nextPage, sessionGen: authSessionGenRef.current });
  };

  const showInitialSkeleton = loading && orders.length === 0;
  const showInlineRefresh = loading && orders.length > 0;
  const loadingMessage =
    isBackendWaking && backendReadiness.message
      ? backendReadiness.message
      : "Loading orders...";
  const totalPages = Math.max(1, pagination?.totalPages ?? 1);
  const pageStart = orders.length > 0 ? (currentPage - 1) * ORDERS_PAGE_SIZE + 1 : 0;
  const pageEnd =
    orders.length > 0
      ? Math.min(totalOrdersCount, pageStart + orders.length - 1)
      : 0;

  return (
    <div className="view-container">
      <div className="view-header">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 className="view-title">Orders ({totalOrdersCount})</h2>
            <p className="view-subtitle">Order History • Executed, received, and rejected market orders</p>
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
                  : "Refresh order history"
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
          data-testid="orders-skeleton"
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
            <strong>Error loading orders:</strong> {error}
          </p>
          {isAuthenticated && (
            <button
              type="button"
              className="btn btn-grey"
              onClick={handleRefresh}
              disabled={retryCooldownSec > 0}
              data-testid="orders-retry-button"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {!loading && !error && orders.length === 0 ? (
        <div className="empty-state-card">
          <ReceiptLong className="empty-state-icon" sx={{ fontSize: 48, color: "#94a3b8" }} />
          <h3>No Orders Recorded</h3>
          <p>
            {isAuthenticated
              ? "You haven't placed any orders yet. Select an equity from the Marketwatch and click BUY to execute your first simulated trade."
              : "Session token required to view order history. Please sign in to continue."}
          </p>
        </div>
      ) : (
        orders.length > 0 && (
          <div className={`order-table-container ${showInlineRefresh ? "table-refreshing" : ""}`}>
            {showInlineRefresh && (
              <div className="table-refreshing-bar" role="status" data-testid="orders-refreshing">
                <span className="spinner-ring spinner-ring-sm" aria-hidden="true" />
                <span>
                  {isBackendWaking && backendReadiness.message
                    ? backendReadiness.message
                    : "Refreshing orders..."}
                </span>
              </div>
            )}
            <table className="nivora-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Instrument</th>
                  <th>Exchange</th>
                  <th>Type</th>
                  <th>Side</th>
                  <th>Qty.</th>
                  <th>Execution Price</th>
                  <th>Status & Notes</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => {
                  const isBuy = order.side === "BUY";
                  const isExecuted = order.status === "EXECUTED";
                  const isRejected = order.status === "REJECTED";

                  const timeStr = order.createdAt
                    ? new Date(order.createdAt).toLocaleDateString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })
                    : "—";

                  return (
                    <tr key={order._id}>
                      <td className="cell-muted" style={{ whiteSpace: "nowrap" }}>{timeStr}</td>
                      <td className="cell-bold">{order.symbol}</td>
                      <td>{order.exchange}</td>
                      <td>{order.orderType}</td>
                      <td>
                        <span className={`pill-badge ${isBuy ? "pill-buy" : "pill-sell"}`}>
                          {order.side}
                        </span>
                      </td>
                      <td>{order.quantity}</td>
                      <td>
                        {order.executionPricePaise
                          ? `₹${formatRupees(paiseToRupees(order.executionPricePaise))}`
                          : "—"}
                      </td>
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                          <span
                            className={`status-chip ${
                              isExecuted
                                ? "status-success"
                                : isRejected
                                ? "status-danger"
                                : "status-pending"
                            }`}
                          >
                            {order.status}
                          </span>
                          {isRejected && order.rejectionReason && (
                            <span
                              style={{
                                fontSize: "0.72rem",
                                color: "#B91C1C",
                                marginTop: "2px",
                                maxWidth: "220px",
                                lineHeight: "1.2",
                              }}
                              title={order.rejectionReason}
                            >
                              {order.rejectionCode ? `[${order.rejectionCode}] ` : ""}
                              {order.rejectionReason}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {totalPages > 1 && (
              <div className="table-pagination-bar" data-testid="orders-pagination">
                <span className="table-pagination-info">
                  Showing {pageStart}–{pageEnd} of {totalOrdersCount}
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

export default Orders;
