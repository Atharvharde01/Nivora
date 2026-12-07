/**
 * NIVORA Trading Platform — Dashboard Layout
 * Renders the persistent Marketwatch left sidebar (sliding drawer on tablet/mobile)
 * and dynamic authenticated trading view routes.
 */

import React, { useEffect } from "react";
import { Route, Routes } from "react-router-dom";
import { Close as CloseIcon } from "@mui/icons-material";

import WatchList from "./WatchList";
import Summary from "./Summary";
import MarketsView from "./MarketsView";
import Orders from "./Orders";
import TradesView from "./TradesView";
import Holdings from "./Holdings";
import Positions from "./Positions";
import Funds from "./Funds";
import Apps from "./Apps";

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
      </main>
    </div>
  );
};

export default Dashboard;
