import React from "react";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";
import { AuthProvider, useAuth } from "../../context/AuthContext";
import { PortfolioProvider, usePortfolio } from "../../context/PortfolioContext";
import { OrdersApi, PortfolioApi, AccountsApi } from "../../api/client";
import { Orders } from "../Orders";
import { OrderDto } from "../../api/types";
import {
  resetInFlightGetCacheForTesting,
  resetRateLimitCooldownsForTesting,
} from "../../utils/requestControl";
import { ORDERS_PAGE_SIZE } from "../Orders";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockOrders: OrderDto[] = [
  {
    _id: "ord-1",
    userId: "usr-1",
    practiceAccountId: "acc-1",
    instrumentId: "664000000000000000000020",
    symbol: "INFY",
    exchange: "NSE",
    side: "BUY",
    orderType: "MARKET",
    quantity: 10,
    status: "EXECUTED",
    executedQuantity: 10,
    executionPricePaise: 185000,
    totalValuePaise: 1850000,
    executedAt: "2026-11-18T10:30:01.000Z",
    createdAt: "2026-11-18T10:30:00.000Z",
    updatedAt: "2026-11-18T10:30:01.000Z",
  },
  {
    _id: "ord-2",
    userId: "usr-1",
    practiceAccountId: "acc-1",
    instrumentId: "664000000000000000000021",
    symbol: "TCS",
    exchange: "NSE",
    side: "SELL",
    orderType: "MARKET",
    quantity: 5,
    status: "REJECTED",
    executedQuantity: 0,
    rejectionReason: "Insufficient shares available to execute sell order",
    rejectionCode: "INSUFFICIENT_QUANTITY",
    createdAt: "2026-11-18T11:00:00.000Z",
    updatedAt: "2026-11-18T11:00:01.000Z",
  },
  {
    _id: "ord-3",
    userId: "usr-1",
    practiceAccountId: "acc-1",
    instrumentId: "664000000000000000000022",
    symbol: "RELIANCE",
    exchange: "NSE",
    side: "BUY",
    orderType: "MARKET",
    quantity: 2,
    status: "RECEIVED",
    executedQuantity: 0,
    createdAt: "2026-11-18T11:15:00.000Z",
    updatedAt: "2026-11-18T11:15:00.000Z",
  },
];

const TestAuthHelper: React.FC = () => {
  const { setToken } = useAuth();
  const { triggerOrdersRefresh } = usePortfolio();
  return (
    <div>
      <button onClick={() => setToken("jwt-token-user-1")}>Login User 1</button>
      <button onClick={() => setToken("jwt-token-user-2")}>Login User 2</button>
      <button onClick={() => setToken(null)}>Logout</button>
      <button onClick={() => triggerOrdersRefresh()}>Sync Signal</button>
    </div>
  );
};

const renderOrdersView = () => {
  jest.spyOn(PortfolioApi, "getPortfolio").mockResolvedValue({
    success: true,
    data: {
      practiceAccountId: "acc-1",
      summary: {
        practiceAccountId: "acc-1",
        accountNumber: 1001,
        cashBalancePaise: 100000000,
        totalInvestedPaise: 0,
        currentMarketValuePaise: 0,
        unrealizedPnlPaise: 0,
        realizedPnlPaise: 0,
        totalPnlPaise: 0,
        activePositionsCount: 0,
        hasStaleQuotes: false,
      },
      positions: [],
      activePositionsCount: 0,
    },
  });

  jest.spyOn(AccountsApi, "getActiveAccount").mockResolvedValue({
    success: true,
    data: {
      account: {
        accountId: "acc-1",
        userId: "usr-1",
        accountNumber: 1001,
        status: "ACTIVE",
        initialBalancePaise: 100000000,
        cashBalancePaise: 100000000,
        version: 1,
        createdAt: "2026-11-18T10:00:00.000Z",
        updatedAt: "2026-11-18T10:00:00.000Z",
      },
    },
  });

  return render(
    <AuthProvider>
      <PortfolioProvider>
        <TestAuthHelper />
        <Orders />
      </PortfolioProvider>
    </AuthProvider>
  );
};

describe("Orders Component — Orders History Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("renders unauthenticated empty state when user is not logged in", () => {
    renderOrdersView();
    expect(screen.getByText("Orders (0)")).toBeInTheDocument();
    expect(screen.getByText("No Orders Recorded")).toBeInTheDocument();
    expect(
      screen.getByText(/Session token required to view order history/)
    ).toBeInTheDocument();
  });

  test("fetches and renders orders list when user is authenticated", async () => {
    const getOrdersSpy = jest.spyOn(OrdersApi, "getOrders").mockResolvedValue({
      success: true,
      data: {
        items: mockOrders,
        pagination: { page: 1, limit: 50, total: 3, totalPages: 1 },
      },
    });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(getOrdersSpy).toHaveBeenCalledWith(
        { page: 1, limit: ORDERS_PAGE_SIZE },
        { signal: expect.any(Object) }
      );
      expect(screen.getByText("Orders (3)")).toBeInTheDocument();
    });

    // Verify Executed INFY order
    expect(screen.getByText("INFY")).toBeInTheDocument();
    expect(screen.getAllByText("BUY").length).toBe(2);
    expect(screen.getByText("EXECUTED")).toBeInTheDocument();
    expect(screen.getByText("₹1,850.00")).toBeInTheDocument();

    // Verify Rejected TCS order
    expect(screen.getByText("TCS")).toBeInTheDocument();
    expect(screen.getByText("SELL")).toBeInTheDocument();
    expect(screen.getByText("REJECTED")).toBeInTheDocument();
    expect(
      screen.getByText(/Insufficient shares available to execute sell order/)
    ).toBeInTheDocument();
    expect(screen.getByText(/INSUFFICIENT_QUANTITY/)).toBeInTheDocument();

    // Verify Received RELIANCE order
    expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("RECEIVED")).toBeInTheDocument();
  });

  test("renders empty state when authenticated user has zero orders", async () => {
    jest.spyOn(OrdersApi, "getOrders").mockResolvedValue({
      success: true,
      data: {
        items: [],
        pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
      },
    });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(screen.getByText("No Orders Recorded")).toBeInTheDocument();
      expect(
        screen.getByText(/You haven't placed any orders yet/)
      ).toBeInTheDocument();
    });
  });

  test("displays error state when order fetching fails", async () => {
    jest.spyOn(OrdersApi, "getOrders").mockResolvedValue({
      success: false,
      error: {
        code: "SERVER_ERROR",
        message: "Failed to connect to order execution ledger",
      },
    });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Failed to connect to order execution ledger/)
      ).toBeInTheDocument();
    });
  });

  test("clears orders immediately on logout to maintain session isolation", async () => {
    jest.spyOn(OrdersApi, "getOrders").mockResolvedValue({
      success: true,
      data: {
        items: mockOrders,
        pagination: { page: 1, limit: 50, total: 3, totalPages: 1 },
      },
    });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(screen.getByText("Orders (3)")).toBeInTheDocument();
    });

    // Logout
    await act(async () => {
      fireEvent.click(screen.getByText("Logout"));
    });

    // Orders must be cleared immediately
    expect(screen.getByText("Orders (0)")).toBeInTheDocument();
    expect(screen.queryByText("INFY")).not.toBeInTheDocument();
    expect(screen.queryByText("TCS")).not.toBeInTheDocument();
  });

  test("refresh button re-fetches order history", async () => {
    const getOrdersSpy = jest.spyOn(OrdersApi, "getOrders").mockResolvedValue({
      success: true,
      data: {
        items: [mockOrders[0]],
        pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
      },
    });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(screen.getByText("Orders (1)")).toBeInTheDocument();
    });

    // Click refresh
    const refreshBtn = screen.getByRole("button", { name: /Refresh/i });
    await act(async () => {
      fireEvent.click(refreshBtn);
    });

    expect(getOrdersSpy).toHaveBeenCalledTimes(2);
  });
});

describe("Orders Component — Asynchronous Concurrency & Race Protection Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("User A -> User B switch while orders fetch is pending executes B without waiting and discards A", async () => {
    const deferredA = createDeferred<any>();
    const deferredB = createDeferred<any>();

    let callCount = 0;
    const getOrdersSpy = jest.spyOn(OrdersApi, "getOrders").mockImplementation(() => {
      callCount += 1;
      return callCount === 1 ? deferredA.promise : deferredB.promise;
    });

    renderOrdersView();

    // Step A: User 1 logs in
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    expect(getOrdersSpy).toHaveBeenCalledTimes(1);

    // Step B: User 2 logs in before User 1's request completes
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 2"));
    });

    // Step C: User 2's request executes without waiting for 1
    expect(getOrdersSpy).toHaveBeenCalledTimes(2);

    // Step D: User 2's request completes
    const user2Order: OrderDto = {
      _id: "ord-user-2-1",
      userId: "usr-2",
      practiceAccountId: "acc-user-2",
      instrumentId: "664000000000000000000040",
      symbol: "WIPRO",
      exchange: "NSE",
      side: "BUY",
      orderType: "MARKET",
      quantity: 25,
      status: "EXECUTED",
      executedQuantity: 25,
      executionPricePaise: 45000,
      totalValuePaise: 1125000,
      createdAt: "2026-11-18T13:00:00.000Z",
      updatedAt: "2026-11-18T13:00:01.000Z",
    };

    await act(async () => {
      deferredB.resolve({
        success: true,
        data: {
          items: [user2Order],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    // Verify User 2's order is rendered
    await waitFor(() => {
      expect(screen.getByText("WIPRO")).toBeInTheDocument();
      expect(screen.getByText("25")).toBeInTheDocument();
    });

    // Step E: User 1's delayed response arrives now
    await act(async () => {
      deferredA.resolve({
        success: true,
        data: {
          items: [mockOrders[0]], // INFY
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    // User 1's response must NOT overwrite User 2's data
    expect(screen.getByText("WIPRO")).toBeInTheDocument();
    expect(screen.queryByText("INFY")).not.toBeInTheDocument();
  });

  test("direct User A -> User B switch immediately clears old orders while new fetch is pending", async () => {
    const deferredB = createDeferred<any>();

    let callCount = 0;
    jest.spyOn(OrdersApi, "getOrders").mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve({
          success: true,
          data: {
            items: [mockOrders[0]], // INFY
            pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
          },
        });
      }
      return deferredB.promise;
    });

    renderOrdersView();

    // User 1 logs in and sees INFY
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(screen.getByText("INFY")).toBeInTheDocument();
    });

    // User switches directly to User 2 (request 2 pending)
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 2"));
    });

    // While User 2's request is in-flight, User 1's INFY must be immediately hidden!
    expect(screen.queryByText("INFY")).not.toBeInTheDocument();
    expect(screen.getByText("Loading orders...")).toBeInTheDocument();

    // Resolve User 2's request
    await act(async () => {
      deferredB.resolve({
        success: true,
        data: {
          items: [mockOrders[1]], // TCS
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText("TCS")).toBeInTheDocument();
      expect(screen.queryByText("INFY")).not.toBeInTheDocument();
    });
  });

  test("out-of-order responses within same session: older superseded request does not overwrite newer result", async () => {
    const deferred1 = createDeferred<any>();
    const deferred2 = createDeferred<any>();

    let count = 0;
    jest.spyOn(OrdersApi, "getOrders").mockImplementation(() => {
      count += 1;
      return count === 1 ? deferred1.promise : deferred2.promise;
    });

    renderOrdersView();

    // Start request 1
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    // Trigger request 2 via refresh signal
    await act(async () => {
      fireEvent.click(screen.getByText("Sync Signal"));
    });

    // Resolve newer request 2 FIRST
    await act(async () => {
      deferred2.resolve({
        success: true,
        data: {
          items: [mockOrders[1]], // TCS
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText("TCS")).toBeInTheDocument();
    });

    // Later, older request 1 resolves
    await act(async () => {
      deferred1.resolve({
        success: true,
        data: {
          items: [mockOrders[0]], // INFY
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    // The newer request 2 result (TCS) must remain; INFY must NOT overwrite it
    expect(screen.getByText("TCS")).toBeInTheDocument();
    expect(screen.queryByText("INFY")).not.toBeInTheDocument();
  });

  test("newer request loading-state protection: older request does not clear loading for active newer request", async () => {
    const deferred1 = createDeferred<any>();
    const deferred2 = createDeferred<any>();

    let count = 0;
    jest.spyOn(OrdersApi, "getOrders").mockImplementation(() => {
      count += 1;
      return count === 1 ? deferred1.promise : deferred2.promise;
    });

    renderOrdersView();

    // Start request 1
    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    // Start request 2
    await act(async () => {
      fireEvent.click(screen.getByText("Sync Signal"));
    });

    expect(screen.getByText("Loading orders...")).toBeInTheDocument();

    // Older request 1 resolves
    await act(async () => {
      deferred1.resolve({
        success: true,
        data: {
          items: [],
          pagination: { page: 1, limit: 50, total: 0, totalPages: 0 },
        },
      });
    });

    // Loading indicator must STILL be active for pending request 2!
    expect(screen.getByText("Loading orders...")).toBeInTheDocument();

    // Request 2 resolves
    await act(async () => {
      deferred2.resolve({
        success: true,
        data: {
          items: [mockOrders[0]],
          pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
        },
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Loading orders...")).not.toBeInTheDocument();
      expect(screen.getByText("INFY")).toBeInTheDocument();
    });
  });

  test("does not poll /api/v1/orders excessively over 5 minutes and respects 429 Retry-After cooldown", async () => {
    jest.useFakeTimers();
    resetInFlightGetCacheForTesting();
    resetRateLimitCooldownsForTesting();
    try {
      const getOrdersSpy = jest
        .spyOn(OrdersApi, "getOrders")
        .mockResolvedValueOnce({
          success: true,
          data: {
            items: [mockOrders[0]],
            pagination: { page: 1, limit: 50, total: 1, totalPages: 1 },
          },
        })
        .mockRejectedValueOnce({
          response: {
            status: 429,
            headers: { "retry-after": "12" },
            data: {
              error: {
                code: "RATE_LIMIT_EXCEEDED",
                message: "Too many read requests.",
                retryAfterSeconds: 12,
              },
            },
          },
        });

      renderOrdersView();

      await act(async () => {
        fireEvent.click(screen.getByText("Login User 1"));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getOrdersSpy).toHaveBeenCalledTimes(1);

      // Advance 5 full minutes: Orders view must NOT run background polling
      await act(async () => {
        jest.advanceTimersByTime(5 * 60 * 1000);
        await Promise.resolve();
      });
      expect(getOrdersSpy).toHaveBeenCalledTimes(1);

      // Manual refresh hits 429 -> button enters Retry-After cooldown
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getOrdersSpy).toHaveBeenCalledTimes(2);
      const cooldownBtn = screen.getByRole("button", { name: /Retry in \d+s/i });
      expect(cooldownBtn).toBeDisabled();
    } finally {
      resetRateLimitCooldownsForTesting();
      jest.useRealTimers();
    }
  });

  test("preserves loaded rows during refresh, provides inline Retry on failure, and supports pagination", async () => {
    const refreshDeferred = createDeferred<any>();
    const getOrdersSpy = jest
      .spyOn(OrdersApi, "getOrders")
      .mockResolvedValueOnce({
        success: true,
        data: {
          items: [mockOrders[0]], // INFY
          pagination: { page: 1, limit: ORDERS_PAGE_SIZE, total: 25, totalPages: 2 },
        },
      })
      .mockImplementationOnce(() => refreshDeferred.promise)
      .mockResolvedValueOnce({
        success: true,
        data: {
          items: [mockOrders[1]], // TCS on page 2
          pagination: { page: 2, limit: ORDERS_PAGE_SIZE, total: 25, totalPages: 2 },
        },
      })
      .mockRejectedValueOnce(new Error("Temporary 503"))
      .mockResolvedValueOnce({
        success: true,
        data: {
          items: [mockOrders[2]], // RELIANCE after retry
          pagination: { page: 2, limit: ORDERS_PAGE_SIZE, total: 25, totalPages: 2 },
        },
      });

    renderOrdersView();

    await act(async () => {
      fireEvent.click(screen.getByText("Login User 1"));
    });

    await waitFor(() => {
      expect(screen.getByText("Orders (25)")).toBeInTheDocument();
      expect(screen.getByText("INFY")).toBeInTheDocument();
      expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    });

    // Trigger refresh: previously loaded INFY stays visible with refreshing bar
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh/i }));
    });
    expect(screen.getByText("INFY")).toBeInTheDocument();
    expect(screen.getByTestId("orders-refreshing")).toBeInTheDocument();

    await act(async () => {
      refreshDeferred.resolve({
        success: true,
        data: {
          items: [mockOrders[0]],
          pagination: { page: 1, limit: ORDERS_PAGE_SIZE, total: 25, totalPages: 2 },
        },
      });
    });

    // Navigate to page 2
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
    });
    await waitFor(() => {
      expect(getOrdersSpy).toHaveBeenLastCalledWith(
        { page: 2, limit: ORDERS_PAGE_SIZE },
        { signal: expect.any(Object) }
      );
      expect(screen.getByText("TCS")).toBeInTheDocument();
      expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    });

    // Simulate failed refresh -> inline Retry button recovers
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh/i }));
    });
    await waitFor(() => {
      expect(screen.getByText(/Temporary 503/)).toBeInTheDocument();
      expect(screen.getByText("TCS")).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("orders-retry-button"));
    });
    await waitFor(() => {
      expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    });
  });
});
