import {
  apiClient,
  AuthApi,
  clearInMemoryCsrfToken,
  getInMemoryCsrfToken,
  resetRefreshDeduplicationForTesting,
  setInMemoryCsrfToken,
  setTokenGetter,
  setOnUnauthorized,
  DEFAULT_API_URL,
  DEFAULT_FRONTEND_URL,
  API_TIMEOUT_MS,
  LONG_READ_TIMEOUT_MS,
  AUTH_LIFECYCLE_TIMEOUT_MS,
  MAX_SAFE_GET_RETRIES,
  resolveRequestTimeoutMs,
  isRetryableTransientGetError,
  setSafeGetRetryConfigForTesting,
  getFrontendSignupUrl,
  resolveDashboardApiBaseUrl,
  resolveFrontendUrl,
  WatchlistApi,
  InstrumentsApi,
  OrdersApi,
  PortfolioApi,
  AccountsApi,
} from "../client";

describe("API Client Configuration & Interceptors", () => {
  afterEach(() => {
    setTokenGetter(() => null);
    setOnUnauthorized(() => {});
    jest.restoreAllMocks();
  });

  test("configures default baseURL and timeout", () => {
    expect(apiClient.defaults.baseURL).toBe(DEFAULT_API_URL);
    expect(apiClient.defaults.timeout).toBe(API_TIMEOUT_MS);
  });

  test("resolves same-origin relative URLs in production and prevents protocol-relative signup URLs", () => {
    expect(resolveDashboardApiBaseUrl(undefined, "development")).toBe(DEFAULT_API_URL);
    expect(resolveDashboardApiBaseUrl(undefined, "test")).toBe(DEFAULT_API_URL);
    expect(resolveDashboardApiBaseUrl(undefined, "production")).toBe("");
    expect(resolveDashboardApiBaseUrl("/", "production")).toBe("");
    expect(resolveDashboardApiBaseUrl("https://api.nivora.example/", "production")).toBe(
      "https://api.nivora.example"
    );

    expect(resolveFrontendUrl(undefined, "development")).toBe(DEFAULT_FRONTEND_URL);
    expect(resolveFrontendUrl(undefined, "test")).toBe(DEFAULT_FRONTEND_URL);
    expect(resolveFrontendUrl(undefined, "production")).toBe("/");
    expect(resolveFrontendUrl("/", "production")).toBe("/");
    expect(resolveFrontendUrl("https://nivora-demo.vercel.app///", "production")).toBe(
      "https://nivora-demo.vercel.app"
    );

    expect(getFrontendSignupUrl("/")).toBe("/signup");
    expect(getFrontendSignupUrl("///")).toBe("/signup");
    expect(getFrontendSignupUrl("")).toBe("/signup");
    expect(getFrontendSignupUrl("https://nivora-demo.vercel.app/")).toBe(
      "https://nivora-demo.vercel.app/signup"
    );
    expect(getFrontendSignupUrl("http://localhost:3000")).toBe(
      "http://localhost:3000/signup"
    );
  });

  test("injects Bearer token into request headers when token getter returns a token", async () => {
    const mockToken = "mock-jwt-token-12345";
    setTokenGetter(() => mockToken);

    // Test the request interceptor handler directly
    const interceptor = (apiClient.interceptors.request as any).handlers[0];
    const config = {
      headers: {
        set: jest.fn(),
      },
    };

    interceptor.fulfilled(config);
    expect(config.headers.set).toHaveBeenCalledWith(
      "Authorization",
      `Bearer ${mockToken}`
    );
  });

  test("does not set Authorization header when token getter returns null", async () => {
    setTokenGetter(() => null);

    const interceptor = (apiClient.interceptors.request as any).handlers[0];
    const config = {
      headers: {
        set: jest.fn(),
      },
    };

    interceptor.fulfilled(config);
    expect(config.headers.set).not.toHaveBeenCalled();
  });

  test("invokes onUnauthorized handler on 401 response", () => {
    const unauthorizedCallback = jest.fn();
    setOnUnauthorized(unauthorizedCallback);

    const interceptor = (apiClient.interceptors.response as any).handlers[0];
    const error401 = {
      response: {
        status: 401,
      },
    };

    expect(() => interceptor.rejected(error401)).rejects.toBeDefined();
    expect(unauthorizedCallback).toHaveBeenCalled();
  });

  describe("WatchlistApi Endpoints", () => {
    test("getWatchlist calls GET /api/v1/watchlist", async () => {
      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValue({
        data: { success: true, data: { items: [], count: 0 } },
      });

      const res = await WatchlistApi.getWatchlist();
      expect(getSpy).toHaveBeenCalledWith("/api/v1/watchlist");
      expect(res.data?.count).toBe(0);
    });

    test("addItem calls POST /api/v1/watchlist/items with payload", async () => {
      const postSpy = jest.spyOn(apiClient, "post").mockResolvedValue({
        data: {
          success: true,
          data: {
            item: {
              id: "w-1",
              instrumentId: "664000000000000000000010",
              symbol: "RELIANCE",
            },
          },
        },
      });

      await WatchlistApi.addItem("664000000000000000000010");
      expect(postSpy).toHaveBeenCalledWith("/api/v1/watchlist/items", {
        instrumentId: "664000000000000000000010",
      });
    });

    test("removeItem calls DELETE /api/v1/watchlist/items/:instrumentId", async () => {
      const deleteSpy = jest.spyOn(apiClient, "delete").mockResolvedValue({
        data: {
          success: true,
          data: { success: true, removedInstrumentId: "664000000000000000000010" },
        },
      });

      await WatchlistApi.removeItem("664000000000000000000010");
      expect(deleteSpy).toHaveBeenCalledWith(
        "/api/v1/watchlist/items/664000000000000000000010"
      );
    });

    test("reorder calls PATCH /api/v1/watchlist/reorder with payload", async () => {
      const patchSpy = jest.spyOn(apiClient, "patch").mockResolvedValue({
        data: {
          success: true,
          data: { items: [], count: 0 },
        },
      });

      const ids = [
        "664000000000000000000010",
        "664000000000000000000011",
      ];
      await WatchlistApi.reorder(ids);
      expect(patchSpy).toHaveBeenCalledWith("/api/v1/watchlist/reorder", {
        instrumentIds: ids,
      });
    });
  });

  describe("InstrumentsApi Search Endpoints", () => {
    test("search calls GET /api/v1/instruments with params and signal", async () => {
      const controller = new AbortController();
      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValue({
        data: {
          success: true,
          data: { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 1 } },
        },
      });

      await InstrumentsApi.search(
        { search: "reliance", isTradable: true, page: 1, limit: 10 },
        { signal: controller.signal }
      );

      expect(getSpy).toHaveBeenCalledWith("/api/v1/instruments", {
        params: { search: "reliance", isTradable: true, page: 1, limit: 10 },
        signal: controller.signal,
      });
    });
  });

  describe("OrdersApi, PortfolioApi & AccountsApi Corrected Endpoints", () => {
    test("OrdersApi.placeOrder sends POST /api/v1/orders with Idempotency-Key header and clean payload", async () => {
      const postSpy = jest.spyOn(apiClient, "post").mockResolvedValue({
        data: {
          success: true,
          data: {
            status: "EXECUTED",
            wasIdempotentReplay: false,
            order: { _id: "ord-1", status: "EXECUTED" },
            trade: { _id: "trd-1" },
          },
        },
      });

      const payload = {
        instrumentId: "664000000000000000000010",
        side: "BUY" as const,
        quantity: 5,
      };
      const idempotencyKey = "test-idempotency-key-12345";

      const res = await OrdersApi.placeOrder(payload, idempotencyKey);
      expect(postSpy).toHaveBeenCalledWith("/api/v1/orders", payload, {
        headers: {
          "Idempotency-Key": idempotencyKey,
        },
      });
      expect(res.data?.status).toBe("EXECUTED");
    });

    test("OrdersApi.getOrders calls GET /api/v1/orders with query parameters", async () => {
      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValue({
        data: {
          success: true,
          data: { items: [] },
        },
      });

      await OrdersApi.getOrders({ page: 2, limit: 10 });
      expect(getSpy).toHaveBeenCalledWith("/api/v1/orders", {
        params: { page: 2, limit: 10 },
      });
    });

    test("PortfolioApi.getPortfolio calls GET /api/v1/portfolio", async () => {
      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValue({
        data: {
          success: true,
          data: {
            practiceAccountId: "acc-1",
            summary: { cashBalancePaise: 100000000 },
            positions: [],
            activePositionsCount: 0,
          },
        },
      });

      const res = await PortfolioApi.getPortfolio();
      expect(getSpy).toHaveBeenCalledWith("/api/v1/portfolio", {
        params: undefined,
      });
      expect(res.data?.practiceAccountId).toBe("acc-1");
    });

    test("AccountsApi.getActiveAccount calls GET /api/v1/accounts/active", async () => {
      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValue({
        data: {
          success: true,
          data: {
            account: {
              accountId: "acc-1",
              accountNumber: 1001,
              cashBalancePaise: 100000000,
            },
          },
        },
      });

      const res = await AccountsApi.getActiveAccount();
      expect(getSpy).toHaveBeenCalledWith("/api/v1/accounts/active");
      expect(res.data?.account.accountNumber).toBe(1001);
    });
  });

  describe("Phase 6.5.1 — AuthApi Cross-Origin In-Memory CSRF Bootstrap, Rotation & Logout", () => {
    beforeEach(() => {
      resetRefreshDeduplicationForTesting();
    });

    afterEach(() => {
      resetRefreshDeduplicationForTesting();
      jest.restoreAllMocks();
    });

    test("configures apiClient with withCredentials: true for host-only API cookies", () => {
      expect(apiClient.defaults.withCredentials).toBe(true);
    });

    test("bootstraps CSRF via GET /auth/csrf without reading document.cookie, sends X-CSRF-Token on refresh, and stores rotated token in memory", async () => {
      const cookieGetterSpy = jest
        .spyOn(document, "cookie", "get")
        .mockReturnValue("");
      const storageSetSpy = jest.spyOn(Storage.prototype, "setItem");

      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValueOnce({
        data: {
          success: true,
          csrfToken: "bootstrap-salt.bootstrap-hmac",
        },
      });
      const postSpy = jest.spyOn(apiClient, "post").mockResolvedValueOnce({
        data: {
          success: true,
          accessToken: "fresh-access-jwt",
          csrfToken: "rotated-salt.rotated-hmac",
          user: {
            id: "user-1",
            email: "trader@nivora.in",
            displayName: "Atharv Harde",
            status: "ACTIVE",
          },
          session: {
            id: "sess-1",
            status: "ACTIVE",
            idleExpiresAt: "2026-12-20T00:00:00.000Z",
            absoluteExpiresAt: "2027-01-12T00:00:00.000Z",
          },
        },
      });

      const res = await AuthApi.refresh();

      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledWith("/auth/csrf");
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(postSpy).toHaveBeenCalledWith(
        "/auth/refresh",
        {},
        {
          headers: {
            "X-CSRF-Token": "bootstrap-salt.bootstrap-hmac",
          },
        }
      );
      expect(res.accessToken).toBe("fresh-access-jwt");
      expect(getInMemoryCsrfToken()).toBe("rotated-salt.rotated-hmac");
      expect(cookieGetterSpy).not.toHaveBeenCalled();
      expect(storageSetSpy).not.toHaveBeenCalled();
    });

    test("reuses cached in-memory CSRF token on subsequent refresh without redundant GET /auth/csrf", async () => {
      setInMemoryCsrfToken("cached-salt.cached-hmac");

      const getSpy = jest.spyOn(apiClient, "get");
      const postSpy = jest.spyOn(apiClient, "post").mockResolvedValueOnce({
        data: {
          success: true,
          accessToken: "jwt-2",
          csrfToken: "rotated-2.hmac-2",
          user: {
            id: "user-1",
            email: "trader@nivora.in",
            displayName: "Atharv Harde",
            status: "ACTIVE",
          },
          session: {
            id: "sess-1",
            status: "ACTIVE",
            idleExpiresAt: "2026-12-20T00:00:00.000Z",
            absoluteExpiresAt: "2027-01-12T00:00:00.000Z",
          },
        },
      });

      const res = await AuthApi.refresh();

      expect(getSpy).not.toHaveBeenCalled();
      expect(postSpy).toHaveBeenCalledWith(
        "/auth/refresh",
        {},
        {
          headers: {
            "X-CSRF-Token": "cached-salt.cached-hmac",
          },
        }
      );
      expect(res.accessToken).toBe("jwt-2");
      expect(getInMemoryCsrfToken()).toBe("rotated-2.hmac-2");
    });

    test("auto-recovers once when cached CSRF token receives 403 CSRF_TOKEN_MISMATCH", async () => {
      setInMemoryCsrfToken("stale-salt.stale-hmac");

      const csrfMismatchError = {
        isAxiosError: true,
        response: {
          status: 403,
          data: {
            success: false,
            error: {
              code: "CSRF_TOKEN_MISMATCH",
              message: "Invalid or missing CSRF token.",
            },
          },
        },
      };

      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValueOnce({
        data: {
          success: true,
          csrfToken: "fresh-salt.fresh-hmac",
        },
      });
      const postSpy = jest
        .spyOn(apiClient, "post")
        .mockRejectedValueOnce(csrfMismatchError)
        .mockResolvedValueOnce({
          data: {
            success: true,
            accessToken: "recovered-jwt",
            csrfToken: "final-salt.final-hmac",
            user: {
              id: "user-1",
              email: "trader@nivora.in",
              displayName: "Atharv Harde",
              status: "ACTIVE",
            },
            session: {
              id: "sess-1",
              status: "ACTIVE",
              idleExpiresAt: "2026-12-20T00:00:00.000Z",
              absoluteExpiresAt: "2027-01-12T00:00:00.000Z",
            },
          },
        });

      const res = await AuthApi.refresh();

      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledWith("/auth/csrf");
      expect(postSpy).toHaveBeenCalledTimes(2);
      expect(postSpy).toHaveBeenNthCalledWith(
        1,
        "/auth/refresh",
        {},
        { headers: { "X-CSRF-Token": "stale-salt.stale-hmac" } }
      );
      expect(postSpy).toHaveBeenNthCalledWith(
        2,
        "/auth/refresh",
        {},
        { headers: { "X-CSRF-Token": "fresh-salt.fresh-hmac" } }
      );
      expect(res.accessToken).toBe("recovered-jwt");
      expect(getInMemoryCsrfToken()).toBe("final-salt.final-hmac");
    });

    test("deduplicates concurrent CSRF bootstrap and refresh requests (single-flight)", async () => {
      const getSpy = jest.spyOn(apiClient, "get").mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    success: true,
                    csrfToken: "sf-salt.sf-hmac",
                  },
                }),
              15
            )
          )
      );
      const postSpy = jest.spyOn(apiClient, "post").mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  data: {
                    success: true,
                    accessToken: "single-flight-jwt",
                    csrfToken: "sf-rot.sf-rot-hmac",
                    user: {
                      id: "user-1",
                      email: "trader@nivora.in",
                      displayName: "Atharv Harde",
                      status: "ACTIVE",
                    },
                    session: {
                      id: "sess-1",
                      status: "ACTIVE",
                      idleExpiresAt: "2026-12-20T00:00:00.000Z",
                      absoluteExpiresAt: "2027-01-12T00:00:00.000Z",
                    },
                  },
                }),
              15
            )
          )
      );

      const [r1, r2, r3] = await Promise.all([
        AuthApi.refreshDeduplicated(),
        AuthApi.refreshDeduplicated(),
        AuthApi.refreshDeduplicated(),
      ]);

      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(r1.accessToken).toBe("single-flight-jwt");
      expect(r2.accessToken).toBe("single-flight-jwt");
      expect(r3.accessToken).toBe("single-flight-jwt");
      expect(getInMemoryCsrfToken()).toBe("sf-rot.sf-rot-hmac");
    });

    test("handles CSRF bootstrap failure (401 expired session / 403 untrusted Origin) cleanly without calling /auth/refresh", async () => {
      setInMemoryCsrfToken("old-token.hmac");
      const getSpy = jest.spyOn(apiClient, "get").mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 403,
          data: {
            success: false,
            error: {
              code: "FORBIDDEN",
              message: "Untrusted request origin.",
            },
          },
        },
      });
      const postSpy = jest.spyOn(apiClient, "post");

      await expect(AuthApi.bootstrapCsrf()).rejects.toBeDefined();
      expect(getInMemoryCsrfToken()).toBeNull();
      expect(getSpy).toHaveBeenCalledWith("/auth/csrf");

      // Refresh with bootstrap 401 never posts to /auth/refresh
      getSpy.mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 401,
          data: {
            success: false,
            error: {
              code: "SESSION_EXPIRED",
              message: "Refresh session missing.",
            },
          },
        },
      });
      await expect(AuthApi.refresh()).rejects.toBeDefined();
      expect(postSpy).not.toHaveBeenCalled();
      expect(getInMemoryCsrfToken()).toBeNull();
    });

    test("AuthApi.logout bootstraps CSRF when missing, attaches X-CSRF-Token, and always clears in-memory CSRF token", async () => {
      clearInMemoryCsrfToken();

      const getSpy = jest.spyOn(apiClient, "get").mockResolvedValueOnce({
        data: {
          success: true,
          csrfToken: "logout-salt.logout-hmac",
        },
      });
      const postSpy = jest.spyOn(apiClient, "post").mockResolvedValueOnce({
        data: {
          success: true,
          message: "Logged out successfully.",
        },
      });

      const res = await AuthApi.logout();
      expect(getSpy).toHaveBeenCalledWith("/auth/csrf");
      expect(postSpy).toHaveBeenCalledWith(
        "/auth/logout",
        {},
        {
          headers: {
            "X-CSRF-Token": "logout-salt.logout-hmac",
          },
        }
      );
      expect(res.success).toBe(true);
      expect(getInMemoryCsrfToken()).toBeNull();

      // Even if logout request fails, cached CSRF token is cleared in finally
      setInMemoryCsrfToken("pre-fail.hmac");
      postSpy.mockRejectedValueOnce(new Error("Network error"));
      await expect(AuthApi.logout()).rejects.toThrow("Network error");
      expect(getInMemoryCsrfToken()).toBeNull();
    });
  });

  describe("Production Performance — Endpoint Timeouts & Bounded Safe GET Retry", () => {
    beforeEach(() => {
      resetRefreshDeduplicationForTesting();
    });

    afterEach(() => {
      resetRefreshDeduplicationForTesting();
      jest.restoreAllMocks();
    });

    test("assigns 30s timeout to chart/orders/trades GETs, 20s to auth lifecycle, and keeps 10s for normal requests and POST orders", () => {
      expect(
        resolveRequestTimeoutMs({
          method: "get",
          url: "/api/v1/market/indices/NIFTY50/candles?interval=1m",
        })
      ).toBe(LONG_READ_TIMEOUT_MS);
      expect(
        resolveRequestTimeoutMs({
          method: "get",
          url: "/api/v1/market/instruments/664000000000000000000010/candles",
        })
      ).toBe(LONG_READ_TIMEOUT_MS);
      expect(
        resolveRequestTimeoutMs({ method: "get", url: "/api/v1/orders?page=1&limit=20" })
      ).toBe(LONG_READ_TIMEOUT_MS);
      expect(
        resolveRequestTimeoutMs({ method: "get", url: "/api/v1/trades?page=1&limit=20" })
      ).toBe(LONG_READ_TIMEOUT_MS);

      expect(resolveRequestTimeoutMs({ method: "get", url: "/auth/csrf" })).toBe(
        AUTH_LIFECYCLE_TIMEOUT_MS
      );
      expect(resolveRequestTimeoutMs({ method: "post", url: "/auth/refresh" })).toBe(
        AUTH_LIFECYCLE_TIMEOUT_MS
      );

      // Normal reads and non-idempotent POST order placement stay at bounded default timeout
      expect(resolveRequestTimeoutMs({ method: "get", url: "/api/v1/watchlist" })).toBe(
        API_TIMEOUT_MS
      );
      expect(resolveRequestTimeoutMs({ method: "post", url: "/api/v1/orders" })).toBe(
        API_TIMEOUT_MS
      );

      // Explicit caller timeout override is preserved
      expect(
        resolveRequestTimeoutMs({
          method: "get",
          url: "/api/v1/watchlist",
          timeout: 15000,
        })
      ).toBe(15000);
    });

    test("permits retry strictly for safe GET transient failures and never for 4xx, 429, 500, aborts, or POST/BUY/SELL mutations", () => {
      const getConfig = { method: "get", url: "/api/v1/orders" };

      expect(isRetryableTransientGetError({ code: "ECONNABORTED" }, getConfig)).toBe(true);
      expect(isRetryableTransientGetError({ code: "ETIMEDOUT" }, getConfig)).toBe(true);
      expect(
        isRetryableTransientGetError({ isAxiosError: true, code: "ERR_NETWORK" }, getConfig)
      ).toBe(true);
      expect(isRetryableTransientGetError({ response: { status: 502 } }, getConfig)).toBe(true);
      expect(isRetryableTransientGetError({ response: { status: 503 } }, getConfig)).toBe(true);
      expect(isRetryableTransientGetError({ response: { status: 504 } }, getConfig)).toBe(true);

      // Stops after MAX_SAFE_GET_RETRIES
      expect(
        isRetryableTransientGetError(
          { response: { status: 503 } },
          { ...getConfig, _transientRetryCount: MAX_SAFE_GET_RETRIES }
        )
      ).toBe(false);

      // Never retry 4xx, 429, 500, aborts, or BackendUnavailableError
      for (const status of [400, 401, 403, 404, 409, 422, 429, 500]) {
        expect(isRetryableTransientGetError({ response: { status } }, getConfig)).toBe(false);
      }
      expect(isRetryableTransientGetError({ code: "ERR_CANCELED" }, getConfig)).toBe(false);
      expect(isRetryableTransientGetError({ code: "BACKEND_UNAVAILABLE" }, getConfig)).toBe(
        false
      );

      // Never retry POST/PUT/PATCH/DELETE (including BUY/SELL order placement)
      for (const method of ["post", "put", "patch", "delete"]) {
        expect(
          isRetryableTransientGetError(
            { response: { status: 503 } },
            { method, url: "/api/v1/orders" }
          )
        ).toBe(false);
        expect(
          isRetryableTransientGetError(
            { code: "ECONNABORTED" },
            { method, url: "/api/v1/orders" }
          )
        ).toBe(false);
      }
    });

    test("response interceptor retries GET on 503/timeout up to 2 times and skips POST /api/v1/orders", async () => {
      setSafeGetRetryConfigForTesting({ enabled: true, baseDelayMs: 0 });
      const interceptor = (apiClient.interceptors.response as any).handlers[0];

      const requestSpy = jest.spyOn(apiClient, "request").mockResolvedValueOnce({
        data: { success: true, data: { items: [] } },
      });

      const getConfig: Record<string, unknown> = {
        method: "get",
        url: "/api/v1/trades",
      };
      const result = await interceptor.rejected({
        config: getConfig,
        response: { status: 503 },
      });
      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(getConfig._transientRetryCount).toBe(1);
      expect(result.data.success).toBe(true);

      // POST order must reject immediately without calling apiClient.request
      requestSpy.mockClear();
      const postError = {
        config: { method: "post", url: "/api/v1/orders" },
        code: "ECONNABORTED",
      };
      await expect(interceptor.rejected(postError)).rejects.toBe(postError);
      expect(requestSpy).not.toHaveBeenCalled();

      // 400 validation error on GET must reject immediately
      const badReqError = {
        config: { method: "get", url: "/api/v1/orders" },
        response: { status: 400 },
      };
      await expect(interceptor.rejected(badReqError)).rejects.toBe(badReqError);
      expect(requestSpy).not.toHaveBeenCalled();
    });
  });
});
