/**
 * NIVORA Trading Platform — Centralized Typed API Client
 * Configured Axios instance with request/response interceptors,
 * in-memory Bearer token injection, and typed resource operations.
 */

import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from "axios";
import {
  buildDedupKey,
  computeBackoffDelayMs,
  inFlightGetDeduplicator,
  isAbortError,
  resetInFlightGetCacheForTesting,
} from "../utils/requestControl";
import {
  configureBackendReadinessBaseUrl,
  ensureBackendReady,
  isBackendReadyFresh,
  isBackendUnavailableError,
  markBackendActivity,
  markBackendPossiblySleeping,
  resetBackendReadinessForTesting,
} from "../utils/backendReadiness";
import {
  ApiResponse,
  AuthCsrfResponse,
  AuthLogoutResponse,
  AuthMeResponse,
  AuthRefreshResponse,
  AuthUserDto,
  MarketCandlesQuery,
  MarketIndexCandlesResult,
  InstrumentCandlesResult,
  MarketIndicesListResult,
  MarketIndexDetail,
  InstrumentQuote,
  InstrumentSummary,
  OrdersListResult,
  PlaceOrderPayload,
  OrderExecutionResult,
  OrderSide,
  OrderStatus,
  PortfolioPositionDto,
  PortfolioResponseData,
  PracticeAccountSummaryDto,
  SearchInstrumentsParams,
  SearchInstrumentsResult,
  TradesListResult,
  UpdateProfilePayload,
  UpdateProfileResult,
  WatchlistItemDto,
  WatchlistResult,
  RemoveWatchlistItemResult,
} from "./types";

export const DEFAULT_API_URL = "http://localhost:5000";
export const DEFAULT_FRONTEND_URL = "http://localhost:3000";
export const API_TIMEOUT_MS = 10000;
export const LONG_READ_TIMEOUT_MS = 30000;
export const AUTH_LIFECYCLE_TIMEOUT_MS = 20000;
export const MAX_SAFE_GET_RETRIES = 2;
export const SAFE_GET_RETRY_BASE_DELAY_MS = 1000;
export const SAFE_GET_RETRY_MAX_DELAY_MS = 8000;
export const CSRF_COOKIE_NAME = "XSRF-TOKEN";
export const CSRF_HEADER_NAME = "X-CSRF-Token";

export function resolveDashboardApiBaseUrl(
  rawEnvUrl: string | undefined,
  nodeEnv: string | undefined
): string {
  if (rawEnvUrl && rawEnvUrl.trim().length > 0) {
    return rawEnvUrl.trim().replace(/\/+$/, "");
  }
  return nodeEnv === "production" ? "" : DEFAULT_API_URL;
}

export function resolveFrontendUrl(
  rawEnvUrl: string | undefined,
  nodeEnv: string | undefined
): string {
  if (rawEnvUrl && rawEnvUrl.trim().length > 0) {
    const normalized = rawEnvUrl.trim().replace(/\/+$/, "");
    return normalized || "/";
  }
  return nodeEnv === "production" ? "/" : DEFAULT_FRONTEND_URL;
}

// Inline literal check lets CRA/Terser dead-code-eliminate localhost fallbacks in production builds.
export const baseURL = process.env.REACT_APP_API_URL
  ? process.env.REACT_APP_API_URL.trim().replace(/\/+$/, "")
  : process.env.NODE_ENV === "production"
  ? ""
  : DEFAULT_API_URL;

export const frontendURL = process.env.REACT_APP_FRONTEND_URL
  ? process.env.REACT_APP_FRONTEND_URL.trim().replace(/\/+$/, "") || "/"
  : process.env.NODE_ENV === "production"
  ? "/"
  : DEFAULT_FRONTEND_URL;

export function getFrontendSignupUrl(baseFrontendUrl: string = frontendURL): string {
  const normalized = baseFrontendUrl.trim().replace(/\/+$/, "");
  return normalized ? `${normalized}/signup` : "/signup";
}

/**
 * Pure in-memory CSRF token store.
 * Never reads API-host cookies via `document.cookie` (which fails across separate origins
 * such as `app.<domain>` -> `api.<domain>`) and never persists to localStorage/sessionStorage.
 */
let inMemoryCsrfToken: string | null = null;
let inflightCsrfBootstrapPromise: Promise<string> | null = null;

export function getInMemoryCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function setInMemoryCsrfToken(token: string | null): void {
  const sanitized =
    typeof token === "string" && token.trim().length > 0 ? token.trim() : null;
  inMemoryCsrfToken = sanitized;
}

export function clearInMemoryCsrfToken(): void {
  inMemoryCsrfToken = null;
}

configureBackendReadinessBaseUrl(baseURL);

export const apiClient: AxiosInstance = axios.create({
  baseURL,
  timeout: API_TIMEOUT_MS,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

let tokenGetter: (() => string | null) | null = null;
let unauthorizedHandler: (() => void) | null = null;
let tokenRefresher: (() => Promise<string | null>) | null = null;
let safeGetRetryBaseDelayMs =
  process.env.NODE_ENV === "test" ? 0 : SAFE_GET_RETRY_BASE_DELAY_MS;
let safeGetRetryEnabled = process.env.NODE_ENV !== "test";

interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  _retriedAfterRefresh?: boolean;
  _transientRetryCount?: number;
  _skipReadinessCheck?: boolean;
  _skipTransientRetry?: boolean;
}

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

function normalizeRequestPathname(url: string | undefined): string {
  if (!url) {
    return "";
  }
  const withoutQuery = url.split("?")[0] || "";
  if (/^https?:\/\//i.test(withoutQuery)) {
    try {
      return new URL(withoutQuery).pathname;
    } catch {
      return withoutQuery;
    }
  }
  return withoutQuery;
}

function isHealthEndpoint(url: string | undefined): boolean {
  const pathname = normalizeRequestPathname(url);
  return pathname === "/health" || pathname.startsWith("/health/");
}

/**
 * Selects an endpoint-appropriate bounded timeout without overriding explicit caller values.
 * Never sets all requests globally to 90 seconds (cold-start waiting is handled separately
 * by the shared `/health/ready` readiness controller).
 */
export function resolveRequestTimeoutMs(config: {
  url?: string;
  method?: string;
  timeout?: number;
}): number {
  if (
    typeof config.timeout === "number" &&
    config.timeout > 0 &&
    config.timeout !== API_TIMEOUT_MS
  ) {
    return config.timeout;
  }

  const method = (config.method || "get").toLowerCase();
  const pathname = normalizeRequestPathname(config.url);

  if (
    method === "get" &&
    (pathname.endsWith("/candles") ||
      pathname === "/api/v1/orders" ||
      pathname.startsWith("/api/v1/orders/") ||
      pathname === "/api/v1/trades" ||
      pathname.startsWith("/api/v1/trades/"))
  ) {
    return LONG_READ_TIMEOUT_MS;
  }

  if (pathname === "/auth/csrf" || pathname === "/auth/refresh") {
    return AUTH_LIFECYCLE_TIMEOUT_MS;
  }

  return API_TIMEOUT_MS;
}

/**
 * Returns true when an error represents a transient network, timeout, or gateway (502/503/504)
 * failure rather than an application/auth/validation response.
 */
export function isTransientTransportOrGatewayError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  if (isAbortError(err) || isBackendUnavailableError(err)) {
    return false;
  }
  const axiosLike = err as {
    code?: string;
    isAxiosError?: boolean;
    response?: { status?: number };
  };
  const status = axiosLike.response?.status;
  if (typeof status === "number") {
    return TRANSIENT_GATEWAY_STATUSES.has(status);
  }
  if (axiosLike.code === "ECONNABORTED" || axiosLike.code === "ETIMEDOUT") {
    return true;
  }
  if (axiosLike.code === "ERR_NETWORK" || axiosLike.isAxiosError) {
    return true;
  }
  return false;
}

/**
 * Returns true when a failed request is eligible for bounded automatic retry.
 * Strictly permits safe GET requests on transient transport/timeout/502/503/504 failures.
 * Never retries 4xx (400/401/403/404/422/429), 500, aborts, or non-GET mutations (BUY/SELL/OTP).
 */
export function isRetryableTransientGetError(
  error: unknown,
  config?: {
    url?: string;
    method?: string;
    signal?: unknown;
    _skipTransientRetry?: boolean;
    _transientRetryCount?: number;
  }
): boolean {
  if (!config || config._skipTransientRetry || isHealthEndpoint(config.url)) {
    return false;
  }
  if ((config.method || "get").toLowerCase() !== "get") {
    return false;
  }
  if ((config.signal as { aborted?: boolean } | undefined)?.aborted) {
    return false;
  }
  if ((config._transientRetryCount ?? 0) >= MAX_SAFE_GET_RETRIES) {
    return false;
  }
  return isTransientTransportOrGatewayError(error);
}

function waitForRetryDelay(
  delayMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    const cancelErr = new Error("canceled");
    cancelErr.name = "CanceledError";
    (cancelErr as Error & { code?: string }).code = "ERR_CANCELED";
    return Promise.reject(cancelErr);
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const cancelErr = new Error("canceled");
      cancelErr.name = "CanceledError";
      (cancelErr as Error & { code?: string }).code = "ERR_CANCELED";
      reject(cancelErr);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function setSafeGetRetryConfigForTesting(options?: {
  enabled?: boolean;
  baseDelayMs?: number;
}): void {
  safeGetRetryEnabled =
    options?.enabled !== undefined
      ? options.enabled
      : process.env.NODE_ENV !== "test";
  safeGetRetryBaseDelayMs =
    options?.baseDelayMs !== undefined
      ? options.baseDelayMs
      : process.env.NODE_ENV === "test"
      ? 0
      : SAFE_GET_RETRY_BASE_DELAY_MS;
}

/**
 * Registers an in-memory token retrieval function.
 * Called by AuthContext to ensure the Bearer token stays in React memory.
 */
export function setTokenGetter(getter: () => string | null): void {
  tokenGetter = getter;
}

/**
 * Registers a handler called when backend responds with 401 Unauthorized
 * and session recovery is unavailable or fails.
 */
export function setOnUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

/**
 * Registers an optional single-flight token refresher used to recover
 * transparently from short-lived 15-minute access token expiry.
 */
export function setTokenRefresher(
  refresher: (() => Promise<string | null>) | null
): void {
  tokenRefresher = refresher;
}

// Request Interceptor 0 (synchronous): Attach in-memory bearer token & endpoint-appropriate timeout
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    if (tokenGetter) {
      const token = tokenGetter();
      if (token && token.trim().length > 0) {
        config.headers.set("Authorization", `Bearer ${token.trim()}`);
      }
    }
    if (config.url) {
      config.timeout = resolveRequestTimeoutMs(config);
    }
    return config;
  },
  (error: unknown) => Promise.reject(error)
);

// Request Interceptor 1 (runs before Interceptor 0 in Axios LIFO order):
// Shares a single-flight `/health/ready` check before the first request after inactivity.
apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const retryable = config as RetryableRequestConfig;
    if (
      retryable._skipReadinessCheck ||
      isHealthEndpoint(retryable.url) ||
      isBackendReadyFresh()
    ) {
      return config;
    }
    return ensureBackendReady({
      signal: retryable.signal as AbortSignal | undefined,
    }).then(() => config);
  },
  (error: unknown) => Promise.reject(error)
);

// Response Interceptor: Transparent single-retry refresh on 401, activity tracking,
// and bounded exponential backoff retry strictly for safe GET transient failures.
apiClient.interceptors.response.use(
  (response) => {
    markBackendActivity();
    return response;
  },
  (error: AxiosError<ApiResponse<unknown>>) => {
    if (isBackendUnavailableError(error)) {
      return Promise.reject(error);
    }

    if (error.response?.status === 401) {
      markBackendActivity();
      const config = error.config as RetryableRequestConfig | undefined;
      const requestUrl = config?.url || "";
      const isAuthLifecycleEndpoint =
        requestUrl.includes("/auth/csrf") ||
        requestUrl.includes("/auth/refresh") ||
        requestUrl.includes("/auth/logout");

      if (isAuthLifecycleEndpoint) {
        return Promise.reject(error);
      }

      if (tokenRefresher && config && !config._retriedAfterRefresh) {
        config._retriedAfterRefresh = true;
        return tokenRefresher()
          .then((newToken) => {
            if (newToken && newToken.trim().length > 0) {
              if (config.headers && typeof config.headers.set === "function") {
                config.headers.set("Authorization", `Bearer ${newToken.trim()}`);
              } else {
                config.headers = {
                  ...(config.headers as Record<string, string> | undefined),
                  Authorization: `Bearer ${newToken.trim()}`,
                } as InternalAxiosRequestConfig["headers"];
              }
              return apiClient.request(config);
            }
            if (unauthorizedHandler) {
              unauthorizedHandler();
            }
            return Promise.reject(error);
          })
          .catch(() => {
            if (unauthorizedHandler) {
              unauthorizedHandler();
            }
            return Promise.reject(error);
          });
      }

      if (unauthorizedHandler) {
        unauthorizedHandler();
      }
      return Promise.reject(error);
    }

    const config = error.config as RetryableRequestConfig | undefined;
    if (isTransientTransportOrGatewayError(error)) {
      // Trigger single-flight readiness check on the next request/retry in case Render slept
      markBackendPossiblySleeping();

      if (safeGetRetryEnabled && isRetryableTransientGetError(error, config) && config) {
        const nextAttempt = (config._transientRetryCount ?? 0) + 1;
        config._transientRetryCount = nextAttempt;
        const delayMs =
          safeGetRetryBaseDelayMs > 0
            ? computeBackoffDelayMs(nextAttempt, {
                baseDelayMs: safeGetRetryBaseDelayMs,
                maxDelayMs: SAFE_GET_RETRY_MAX_DELAY_MS,
              })
            : 0;

        return waitForRetryDelay(
          delayMs,
          config.signal as AbortSignal | undefined
        ).then(() => apiClient.request(config));
      }
    } else if (error.response && error.response.status >= 200 && error.response.status < 500) {
      markBackendActivity();
    }

    return Promise.reject(error);
  }
);

// ==================== AUTHENTICATION RESOURCE METHODS ====================

let inflightRefreshPromise: Promise<AuthRefreshResponse> | null = null;

/**
 * Resets module-level refresh, CSRF bootstrap, and GET deduplication state (used in isolated unit tests).
 */
export function resetRefreshDeduplicationForTesting(): void {
  inflightRefreshPromise = null;
  inflightCsrfBootstrapPromise = null;
  inMemoryCsrfToken = null;
  resetInFlightGetCacheForTesting();
  resetBackendReadinessForTesting();
  setSafeGetRetryConfigForTesting();
}

export { resetInFlightGetCacheForTesting };

function getCurrentTokenScope(): string | null {
  return tokenGetter ? tokenGetter() : null;
}

function isCsrfMismatchError(err: unknown): boolean {
  if (!axios.isAxiosError(err)) {
    return false;
  }
  const status = err.response?.status;
  const code = (err.response?.data as { error?: { code?: string } } | undefined)
    ?.error?.code;
  return status === 403 && code === "CSRF_TOKEN_MISMATCH";
}

export const AuthApi = {
  /**
   * GET /auth/csrf
   * Bootstraps a session-bound HMAC-signed CSRF token from the backend using the
   * browser-attached HttpOnly refresh cookie, storing the token strictly in memory.
   */
  async bootstrapCsrf(): Promise<string> {
    try {
      const res = await apiClient.get<AuthCsrfResponse>("/auth/csrf");
      const csrfToken = res.data?.csrfToken?.trim();
      if (!res.data?.success || !csrfToken) {
        clearInMemoryCsrfToken();
        throw new Error("Unable to bootstrap session CSRF token.");
      }
      setInMemoryCsrfToken(csrfToken);
      return csrfToken;
    } catch (err) {
      clearInMemoryCsrfToken();
      throw err;
    }
  },

  /**
   * Single-flight deduplicated CSRF bootstrap wrapper.
   * Prevents StrictMode double-mounts or concurrent startup calls from hitting /auth/csrf twice.
   */
  bootstrapCsrfDeduplicated(): Promise<string> {
    if (!inflightCsrfBootstrapPromise) {
      inflightCsrfBootstrapPromise = AuthApi.bootstrapCsrf().finally(() => {
        inflightCsrfBootstrapPromise = null;
      });
    }
    return inflightCsrfBootstrapPromise;
  },

  /**
   * POST /auth/refresh
   * Bootstraps an in-memory session-bound CSRF token when needed, then exchanges the
   * browser-attached HttpOnly refresh cookie (+ X-CSRF-Token header) for a fresh
   * 15-minute access JWT, rotated refresh cookie, and rotated CSRF token.
   */
  async refresh(): Promise<AuthRefreshResponse> {
    const executeRefresh = async (
      csrfToken: string
    ): Promise<AuthRefreshResponse> => {
      const res = await apiClient.post<AuthRefreshResponse>(
        "/auth/refresh",
        {},
        {
          headers: {
            [CSRF_HEADER_NAME]: csrfToken,
          },
        }
      );
      if (res.data?.csrfToken && res.data.csrfToken.trim().length > 0) {
        setInMemoryCsrfToken(res.data.csrfToken);
      }
      return res.data;
    };

    const hadCachedCsrf = Boolean(inMemoryCsrfToken);
    const csrfToken =
      inMemoryCsrfToken ?? (await AuthApi.bootstrapCsrfDeduplicated());

    try {
      return await executeRefresh(csrfToken);
    } catch (err: unknown) {
      // If a stale in-memory CSRF token triggered 403 CSRF_TOKEN_MISMATCH (e.g., another tab rotated),
      // bootstrap a fresh session-bound token once and retry refresh once.
      if (hadCachedCsrf && isCsrfMismatchError(err)) {
        clearInMemoryCsrfToken();
        const refreshedCsrfToken = await AuthApi.bootstrapCsrfDeduplicated();
        try {
          return await executeRefresh(refreshedCsrfToken);
        } catch (retryErr: unknown) {
          clearInMemoryCsrfToken();
          throw retryErr;
        }
      }
      clearInMemoryCsrfToken();
      throw err;
    }
  },

  /**
   * Single-flight deduplicated wrapper around AuthApi.refresh().
   * Prevents React 18 StrictMode double-mount or concurrent 401 responses from
   * submitting the same rotating refresh token twice simultaneously.
   */
  refreshDeduplicated(): Promise<AuthRefreshResponse> {
    if (!inflightRefreshPromise) {
      inflightRefreshPromise = AuthApi.refresh().finally(() => {
        inflightRefreshPromise = null;
      });
    }
    return inflightRefreshPromise;
  },

  /**
   * GET /auth/me
   * Fetches the authenticated user's profile and active session metadata.
   */
  async getMe(): Promise<AuthMeResponse> {
    const res = await apiClient.get<AuthMeResponse>("/auth/me");
    return res.data;
  },

  /**
   * POST /auth/logout
   * Revokes the current server session & refresh token family and clears cookies + in-memory CSRF token.
   */
  async logout(): Promise<AuthLogoutResponse> {
    let csrfToken = inMemoryCsrfToken;
    if (!csrfToken) {
      try {
        csrfToken = await AuthApi.bootstrapCsrfDeduplicated();
      } catch {
        csrfToken = null;
      }
    }

    try {
      const res = await apiClient.post<AuthLogoutResponse>(
        "/auth/logout",
        {},
        {
          headers: csrfToken ? { [CSRF_HEADER_NAME]: csrfToken } : {},
        }
      );
      return res.data;
    } finally {
      clearInMemoryCsrfToken();
    }
  },
};

export const UserProfileApi = {
  /**
   * PATCH /api/v1/users/me/profile
   * Persists the authenticated user's updated displayName in MongoDB.
   */
  async updateProfile(
    payload: UpdateProfilePayload
  ): Promise<ApiResponse<UpdateProfileResult>> {
    const res = await apiClient.patch<ApiResponse<UpdateProfileResult>>(
      "/api/v1/users/me/profile",
      {
        displayName: payload.displayName,
      }
    );
    return res.data;
  },
};

export type { AuthUserDto };

// ==================== TYPED RESOURCE METHODS ====================

export const MarketApi = {
  /** Fetch all synthetic indices (NIFTY 50, SENSEX) */
  async getIndices(config?: {
    signal?: AbortSignal;
  }): Promise<ApiResponse<MarketIndicesListResult>> {
    const url = "/api/v1/market/indices";
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<MarketIndicesListResult>>(url, { signal })
          : await apiClient.get<ApiResponse<MarketIndicesListResult>>(url);
        return res.data;
      },
      config?.signal
    );
  },

  /** Fetch a single market index by symbol with full constituent breakdown */
  async getIndex(
    symbol: string,
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<{ index: MarketIndexDetail }>> {
    const url = `/api/v1/market/indices/${encodeURIComponent(symbol)}`;
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<{ index: MarketIndexDetail }>>(url, { signal })
          : await apiClient.get<ApiResponse<{ index: MarketIndexDetail }>>(url);
        return res.data;
      },
      config?.signal
    );
  },

  /** Fetch candles for a market index */
  async getIndexCandles(
    symbol: string,
    query?: MarketCandlesQuery
  ): Promise<ApiResponse<MarketIndexCandlesResult>> {
    const { signal: callerSignal, ...params } = query || {};
    const url = `/api/v1/market/indices/${encodeURIComponent(symbol)}/candles`;
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown>
    );
    return inFlightGetDeduplicator.run(
      key,
      async (sharedSignal) => {
        const res = await apiClient.get<ApiResponse<MarketIndexCandlesResult>>(url, {
          params,
          signal: callerSignal ? sharedSignal : undefined,
        });
        return res.data;
      },
      callerSignal
    );
  },

  /** Fetch candles for an equity instrument */
  async getInstrumentCandles(
    instrumentId: string,
    query?: MarketCandlesQuery
  ): Promise<ApiResponse<InstrumentCandlesResult>> {
    const { signal: callerSignal, ...params } = query || {};
    const url = `/api/v1/market/instruments/${encodeURIComponent(instrumentId)}/candles`;
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown>
    );
    return inFlightGetDeduplicator.run(
      key,
      async (sharedSignal) => {
        const res = await apiClient.get<ApiResponse<InstrumentCandlesResult>>(url, {
          params,
          signal: callerSignal ? sharedSignal : undefined,
        });
        return res.data;
      },
      callerSignal
    );
  },
};

export const InstrumentsApi = {
  /** Search instruments with pagination & filters */
  async search(
    params?: SearchInstrumentsParams,
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<SearchInstrumentsResult>> {
    const res = await apiClient.get<ApiResponse<SearchInstrumentsResult>>(
      "/api/v1/instruments",
      { params, signal: config?.signal }
    );
    return res.data;
  },

  /** Get instrument details by ID */
  async getById(
    instrumentId: string,
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<{ instrument: InstrumentSummary }>> {
    const url = `/api/v1/instruments/${encodeURIComponent(instrumentId)}`;
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<{ instrument: InstrumentSummary }>>(url, {
              signal,
            })
          : await apiClient.get<ApiResponse<{ instrument: InstrumentSummary }>>(url);
        return res.data;
      },
      config?.signal
    );
  },

  /** Get real-time quote for an instrument */
  async getQuote(
    instrumentId: string,
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<{ quote: InstrumentQuote }>> {
    const url = `/api/v1/instruments/${encodeURIComponent(instrumentId)}/quote`;
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<{ quote: InstrumentQuote }>>(url, { signal })
          : await apiClient.get<ApiResponse<{ quote: InstrumentQuote }>>(url);
        return res.data;
      },
      config?.signal
    );
  },
};

export const WatchlistApi = {
  /** Fetch active user's watchlist */
  async getWatchlist(config?: {
    signal?: AbortSignal;
  }): Promise<ApiResponse<WatchlistResult>> {
    const url = "/api/v1/watchlist";
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<WatchlistResult>>(url, { signal })
          : await apiClient.get<ApiResponse<WatchlistResult>>(url);
        return res.data;
      },
      config?.signal
    );
  },

  /** Add an instrument to user's watchlist */
  async addItem(instrumentId: string): Promise<ApiResponse<{ item: WatchlistItemDto }>> {
    const res = await apiClient.post<ApiResponse<{ item: WatchlistItemDto }>>(
      "/api/v1/watchlist/items",
      { instrumentId }
    );
    return res.data;
  },

  /** Remove an instrument from user's watchlist */
  async removeItem(
    instrumentId: string
  ): Promise<ApiResponse<RemoveWatchlistItemResult>> {
    const res = await apiClient.delete<ApiResponse<RemoveWatchlistItemResult>>(
      `/api/v1/watchlist/items/${encodeURIComponent(instrumentId)}`
    );
    return res.data;
  },

  /** Reorder user's watchlist items */
  async reorder(instrumentIds: string[]): Promise<ApiResponse<WatchlistResult>> {
    const res = await apiClient.patch<ApiResponse<WatchlistResult>>(
      "/api/v1/watchlist/reorder",
      { instrumentIds }
    );
    return res.data;
  },
};

export const OrdersApi = {
  /** List user orders */
  async getOrders(
    params?: {
      practiceAccountId?: string;
      instrumentId?: string;
      side?: OrderSide;
      status?: OrderStatus;
      page?: number;
      limit?: number;
    },
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<OrdersListResult>> {
    const url = "/api/v1/orders";
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown> | undefined
    );
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<OrdersListResult>>(url, { params, signal })
          : await apiClient.get<ApiResponse<OrdersListResult>>(url, { params });
        return res.data;
      },
      config?.signal
    );
  },

  /** Place a simulated market order with Idempotency-Key header */
  async placeOrder(
    payload: PlaceOrderPayload,
    idempotencyKey: string
  ): Promise<ApiResponse<OrderExecutionResult>> {
    const res = await apiClient.post<ApiResponse<OrderExecutionResult>>(
      "/api/v1/orders",
      payload,
      {
        headers: {
          "Idempotency-Key": idempotencyKey,
        },
      }
    );
    return res.data;
  },
};

export const TradesApi = {
  /** List user trade executions */
  async getTrades(
    params?: {
      practiceAccountId?: string;
      instrumentId?: string;
      side?: OrderSide;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
    },
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<TradesListResult>> {
    const url = "/api/v1/trades";
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown> | undefined
    );
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<TradesListResult>>(url, { params, signal })
          : await apiClient.get<ApiResponse<TradesListResult>>(url, { params });
        return res.data;
      },
      config?.signal
    );
  },
};

export const PortfolioApi = {
  /** Get full portfolio (summary and active positions) */
  async getPortfolio(
    params?: {
      practiceAccountId?: string;
    },
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<PortfolioResponseData>> {
    const url = "/api/v1/portfolio";
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown> | undefined
    );
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<PortfolioResponseData>>(url, { params, signal })
          : await apiClient.get<ApiResponse<PortfolioResponseData>>(url, { params });
        return res.data;
      },
      config?.signal
    );
  },

  /** Get specific position by instrument ID */
  async getPositionByInstrumentId(
    instrumentId: string,
    params?: { practiceAccountId?: string },
    config?: { signal?: AbortSignal }
  ): Promise<ApiResponse<{ position: PortfolioPositionDto }>> {
    const url = `/api/v1/portfolio/positions/${encodeURIComponent(instrumentId)}`;
    const key = buildDedupKey(
      getCurrentTokenScope(),
      url,
      params as Record<string, unknown> | undefined
    );
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<{ position: PortfolioPositionDto }>>(url, {
              params,
              signal,
            })
          : await apiClient.get<ApiResponse<{ position: PortfolioPositionDto }>>(url, {
              params,
            });
        return res.data;
      },
      config?.signal
    );
  },
};

export const AccountsApi = {
  /** Get current active practice account details */
  async getActiveAccount(config?: {
    signal?: AbortSignal;
  }): Promise<ApiResponse<{ account: PracticeAccountSummaryDto }>> {
    const url = "/api/v1/accounts/active";
    const key = buildDedupKey(getCurrentTokenScope(), url);
    return inFlightGetDeduplicator.run(
      key,
      async (signal) => {
        const res = config?.signal
          ? await apiClient.get<ApiResponse<{ account: PracticeAccountSummaryDto }>>(url, {
              signal,
            })
          : await apiClient.get<ApiResponse<{ account: PracticeAccountSummaryDto }>>(url);
        return res.data;
      },
      config?.signal
    );
  },
};
