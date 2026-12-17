/**
 * NIVORA Trading Platform — Dashboard Layout
 * Renders the persistent Marketwatch left sidebar (sliding drawer on tablet/mobile)
 * and dynamic authenticated trading view routes.
 */

import React, { Suspense, lazy, useEffect } from "react";
import { Route, Routes } from "react-router-dom";
import { Close as CloseIcon } from "@mui/icons-material";

import WatchList from "./WatchList";
import Summary from "./Summary";

// Route-level code splitting for secondary dashboard workspaces (keeps "/" and Marketwatch eager)
const MarketsView = lazy(() => import("./MarketsView"));
const Orders = lazy(() => import("./Orders"));
const TradesView = lazy(() => import("./TradesView"));
const Holdings = lazy(() => import("./Holdings"));
const Positions = lazy(() => import("./Positions"));
const Funds = lazy(() => import("./Funds"));
const Apps = lazy(() => import("./Apps"));

export interface DashboardProps {
  isWatchlistOpen?: boolean;
  onCloseWatchlist?: () => void;
}

export const Dashboard: React.FC<DashboardProps> = ({
  isWatchlistOpen = false,
  onCloseWatchlist,
}) => {
  useEffect(() => {
    if (!isWatchlistOpen || !onCloseWatchlist) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseWatchlist();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isWatchlistOpen, onCloseWatchlist]);

  return (
    <div className="dashboard-container">
      {isWatchlistOpen && onCloseWatchlist && (
        <div
          className="dashboard-sidebar-backdrop"
          role="presentation"
          onClick={onCloseWatchlist}
          data-testid="marketwatch-backdrop"
        />
      )}

      <aside
        className={`dashboard-sidebar-slot ${isWatchlistOpen ? "open" : ""}`}
        aria-label="Marketwatch Sidebar"
        data-testid="marketwatch-sidebar"
      >
        {onCloseWatchlist && (
          <div className="mobile-sidebar-header">
            <span className="mobile-sidebar-title">Marketwatch</span>
            <button
              type="button"
              className="mobile-sidebar-close"
              onClick={onCloseWatchlist}
              aria-label="Close Marketwatch"
            >
              <CloseIcon sx={{ fontSize: 18 }} />
            </button>
          </div>
        )}
        <WatchList isDrawerOpen={isWatchlistOpen} />
      </aside>

      <main className="content">
        <Suspense
          fallback={<div className="loading-state">Loading workspace view...</div>}
        >
          <Routes>
            <Route path="/" element={<Summary />} />
            <Route path="/markets" element={<MarketsView />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/trades" element={<TradesView />} />
            <Route path="/holdings" element={<Holdings />} />
            <Route path="/positions" element={<Positions />} />
            <Route path="/funds" element={<Funds />} />
            <Route path="/apps" element={<Apps />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
};

export default Dashboard;
