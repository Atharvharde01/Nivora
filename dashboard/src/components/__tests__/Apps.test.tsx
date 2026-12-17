/**
 * NIVORA Trading Platform — /apps Platform Overview Tests
 * Verifies:
 * - Email OTP Session and Backend Gateway informational cards are removed
 * - Market Simulation Engine and NIVORA Platform cards remain with expected content and links
 * - ProtectedRoute, user profile dropdown, and server logout continue working from /apps
 */

import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

jest.mock("lightweight-charts", () => ({
  __esModule: true,
  createChart: jest.fn(() => ({
    addSeries: jest.fn(() => ({
      setData: jest.fn(),
      update: jest.fn(),
      applyOptions: jest.fn(),
    })),
    removeSeries: jest.fn(),
    applyOptions: jest.fn(),
    remove: jest.fn(),
    timeScale: jest.fn(() => ({
      fitContent: jest.fn(),
      applyOptions: jest.fn(),
    })),
    subscribeCrosshairMove: jest.fn(),
    unsubscribeCrosshairMove: jest.fn(),
  })),
  CandlestickSeries: "CandlestickSeries",
  ColorType: { Solid: "solid" },
  CrosshairMode: { Normal: 0 },
}));

import Apps from "../Apps";
import Home from "../Home";
import {
  AccountsApi,
  AuthApi,
  frontendURL,
  getFrontendSignupUrl,
  MarketApi,
  PortfolioApi,
  resetRefreshDeduplicationForTesting,
  WatchlistApi,
} from "../../api/client";

function mockAuthenticatedShellApis() {
  jest.spyOn(MarketApi, "getIndices").mockResolvedValue({
    success: true,
    data: { items: [] },
  });
  jest.spyOn(WatchlistApi, "getWatchlist").mockResolvedValue({
    success: true,
    data: { items: [], count: 0 },
  });
  jest.spyOn(PortfolioApi, "getPortfolio").mockResolvedValue({
    success: true,
    data: {
      practiceAccountId: "acc-1",
      summary: {
        practiceAccountId: "acc-1",
        accountNumber: 1,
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
        userId: "user-1",
        accountNumber: 1,
        status: "ACTIVE",
        initialBalancePaise: 100000000,
        cashBalancePaise: 100000000,
        version: 1,
        createdAt: "2026-11-19T00:00:00.000Z",
        updatedAt: "2026-11-19T00:00:00.000Z",
      },
    },
  });
}

describe("Dashboard /apps Platform Overview", () => {
  beforeEach(() => {
    resetRefreshDeduplicationForTesting();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetRefreshDeduplicationForTesting();
  });

  test("renders only Market Simulation Engine and NIVORA Platform cards without Email OTP Session or Backend Gateway", () => {
    render(<Apps />);

    expect(screen.getByText("Apps & Platform Services")).toBeInTheDocument();

    // Removed internal cards must not be rendered
    expect(screen.queryByText("Email OTP Session")).not.toBeInTheDocument();
    expect(screen.queryByText("Session Active")).not.toBeInTheDocument();
    expect(screen.queryByText("Backend Gateway")).not.toBeInTheDocument();
    expect(screen.queryByText("REST API")).not.toBeInTheDocument();
    expect(screen.queryByText(/localhost:5000/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sign out/i })).not.toBeInTheDocument();

    // Retained cards must render cleanly
    const grid = screen.getByTestId("apps-services-grid");
    expect(grid.querySelectorAll(".app-card")).toHaveLength(2);

    expect(screen.getByTestId("app-card-simulation")).toBeInTheDocument();
    expect(screen.getByText("Market Simulation Engine")).toBeInTheDocument();
    expect(screen.getByText("24x7 Engine")).toBeInTheDocument();
    expect(
      screen.getByText(/Continuous synthetic tick and candle generator/i)
    ).toBeInTheDocument();
    expect(screen.getByText("Continuous Active")).toBeInTheDocument();

    expect(screen.getByTestId("app-card-platform")).toBeInTheDocument();
    expect(screen.getByText("NIVORA Platform")).toBeInTheDocument();
    expect(screen.getByText("Integrated")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();

    const publicWebsiteLink = screen.getByRole("link", {
      name: "Public Website",
    });
    expect(publicWebsiteLink).toHaveAttribute("href", frontendURL);
  });

  test("keeps /apps route protected and preserves profile dropdown logout while authenticated", async () => {
    mockAuthenticatedShellApis();
    jest.spyOn(AuthApi, "refresh").mockResolvedValue({
      success: true,
      accessToken: "apps-route-jwt",
      user: {
        id: "user-1",
        email: "trader@nivora.in",
        displayName: "Atharv Harde",
        status: "ACTIVE",
      },
      session: {
        id: "sess-1",
        status: "ACTIVE",
        idleExpiresAt: "2026-11-26T00:00:00.000Z",
        absoluteExpiresAt: "2026-12-19T00:00:00.000Z",
      },
    });
    const logoutSpy = jest.spyOn(AuthApi, "logout").mockResolvedValue({
      success: true,
      message: "Logged out successfully.",
    });
    const redirectSpy = jest.fn();

    render(
      <MemoryRouter initialEntries={["/apps"]}>
        <Home onRedirectToSignup={redirectSpy} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId("apps-services-grid")).toBeInTheDocument();
    });

    expect(screen.queryByText("Email OTP Session")).not.toBeInTheDocument();
    expect(screen.queryByText("Backend Gateway")).not.toBeInTheDocument();
    expect(screen.getByText("Market Simulation Engine")).toBeInTheDocument();
    expect(screen.getByText("NIVORA Platform")).toBeInTheDocument();

    // Open user profile dropdown in Menu.tsx and trigger Logout
    fireEvent.click(screen.getByTestId("user-profile-indicator"));
    expect(screen.getByTestId("user-menu-dropdown")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Logout/i }));
    });

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(redirectSpy).toHaveBeenCalledWith(getFrontendSignupUrl());
    expect(screen.queryByTestId("apps-services-grid")).not.toBeInTheDocument();
  });

  test("redirects unauthenticated visitors on /apps to /signup without rendering cards", async () => {
    mockAuthenticatedShellApis();
    jest
      .spyOn(AuthApi, "refresh")
      .mockRejectedValue(new Error("No active session cookie."));
    const redirectSpy = jest.fn();

    render(
      <MemoryRouter initialEntries={["/apps"]}>
        <Home onRedirectToSignup={redirectSpy} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId("auth-redirect-screen")).toBeInTheDocument();
      expect(redirectSpy).toHaveBeenCalledWith(getFrontendSignupUrl());
    });

    expect(screen.queryByText("Market Simulation Engine")).not.toBeInTheDocument();
    expect(screen.queryByText("NIVORA Platform")).not.toBeInTheDocument();
  });

  test("renders lazy /dashboard/apps route and prefixes internal navigation links when mounted with basename=/dashboard", async () => {
    mockAuthenticatedShellApis();
    jest.spyOn(AuthApi, "refresh").mockResolvedValue({
      success: true,
      accessToken: "basename-jwt",
      user: {
        id: "user-1",
        email: "trader@nivora.in",
        displayName: "Atharv Harde",
        status: "ACTIVE",
      },
      session: {
        id: "sess-1",
        status: "ACTIVE",
        idleExpiresAt: "2026-11-26T00:00:00.000Z",
        absoluteExpiresAt: "2026-12-19T00:00:00.000Z",
      },
    });

    render(
      <MemoryRouter basename="/dashboard" initialEntries={["/dashboard/apps"]}>
        <Home />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId("apps-services-grid")).toBeInTheDocument();
    });

    expect(screen.getByRole("link", { name: /^Orders$/i })).toHaveAttribute(
      "href",
      "/dashboard/orders"
    );
    expect(screen.getByRole("link", { name: /^Holdings$/i })).toHaveAttribute(
      "href",
      "/dashboard/holdings"
    );
    expect(screen.getByRole("link", { name: "Public Website" })).toHaveAttribute(
      "href",
      frontendURL
    );
  });
});
