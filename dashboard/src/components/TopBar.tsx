/**
 * NIVORA Trading Platform — TopBar Component
 * Displays NIVORA brand logo, responsive Marketwatch drawer toggle,
 * persistent synthetic NIFTY 50 and SENSEX ticker indicators, and navigation menu.
 */

import React from "react";
import { Link } from "react-router-dom";
import {
  TrendingUp,
  TrendingDown,
  Remove,
  FormatListBulleted,
} from "@mui/icons-material";
import { useMarket } from "../context/MarketContext";
import {
  bpsToPercent,
  formatIndexPoints,
  indexChangeValueToPoints,
  indexValueToPoints,
} from "../api/types";
import Menu from "./Menu";

export interface TopBarProps {
  isWatchlistOpen?: boolean;
  onToggleWatchlist?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  isWatchlistOpen = false,
  onToggleWatchlist,
}) => {
  const { indices, indicesLoading, selectInstrument, selectedInstrument } =
    useMarket();

  const nifty = indices.find((idx) => idx.symbol === "NIFTY50");
  const sensex = indices.find((idx) => idx.symbol === "SENSEX");

  const handleSelectNifty = () => {
    selectInstrument({
      symbol: "NIFTY 50",
      name: nifty?.name || "NIFTY 50 Synthetic Index",
      type: "index",
      exchange: "NSE",
      indexSymbol: "NIFTY50",
    });
  };

  const handleSelectSensex = () => {
    selectInstrument({
      symbol: "SENSEX",
      name: sensex?.name || "BSE SENSEX Synthetic Index",
      type: "index",
      exchange: "BSE",
      indexSymbol: "SENSEX",
    });
  };

  const handleKeyActivate = (
    event: React.KeyboardEvent<HTMLDivElement>,
    handler: () => void
  ) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handler();
    }
  };

  return (
    <header className="topbar-container" role="banner">
      {/* Brand & Left Indices Area */}
      <div className="topbar-left">
        {onToggleWatchlist && (
          <button
            type="button"
            className={`mobile-watchlist-toggle ${isWatchlistOpen ? "active" : ""}`}
            onClick={onToggleWatchlist}
            aria-label="Toggle Marketwatch"
            aria-expanded={isWatchlistOpen}
            title="Toggle Marketwatch sidebar"
          >
            <FormatListBulleted sx={{ fontSize: 18 }} />
            <span className="mobile-toggle-label">Watchlist</span>
          </button>
        )}

        <Link to="/" className="topbar-brand" title="NIVORA Dashboard">
          <img
            src={`${process.env.PUBLIC_URL}/nivora-logo.svg`}
            alt="NIVORA Logo"
            className="topbar-logo"
            height={28}
          />
        </Link>

        {/* Indices Tickers */}
        <div className="indices-container" aria-label="Market Indices">
          {/* NIFTY 50 Pill */}
          <div
            className={`index-pill ${
              selectedInstrument.symbol === "NIFTY 50" ||
              selectedInstrument.symbol === "NIFTY50"
                ? "active"
                : ""
            }`}
            onClick={handleSelectNifty}
            onKeyDown={(e) => handleKeyActivate(e, handleSelectNifty)}
            role="button"
            tabIndex={0}
            title="Click to view NIFTY 50 in workspace"
          >
            <span className="index-name">NIFTY 50</span>
            {indicesLoading && !nifty ? (
              <span className="index-loading">...</span>
            ) : nifty ? (
              <span className="index-values">
                <span className="index-points">
                  {formatIndexPoints(indexValueToPoints(nifty.currentValue))}
                </span>
                <span
                  className={`index-chg ${
                    nifty.changeBps > 0
                      ? "positive"
                      : nifty.changeBps < 0
                      ? "negative"
                      : "neutral"
                  }`}
                >
                  {nifty.changeBps > 0 ? (
                    <TrendingUp className="chg-icon" />
                  ) : nifty.changeBps < 0 ? (
                    <TrendingDown className="chg-icon" />
                  ) : (
                    <Remove className="chg-icon" />
                  )}
                  {nifty.changeBps > 0 ? "+" : ""}
                  {indexChangeValueToPoints(nifty.changeValue).toFixed(2)} (
                  {nifty.changeBps > 0 ? "+" : ""}
                  {bpsToPercent(nifty.changeBps).toFixed(2)}%)
                </span>
              </span>
            ) : (
              <span className="index-empty">—</span>
            )}
          </div>

          {/* SENSEX Pill */}
          <div
            className={`index-pill ${
              selectedInstrument.symbol === "SENSEX" ? "active" : ""
            }`}
            onClick={handleSelectSensex}
            onKeyDown={(e) => handleKeyActivate(e, handleSelectSensex)}
            role="button"
            tabIndex={0}
            title="Click to view SENSEX in workspace"
          >
            <span className="index-name">SENSEX</span>
            {indicesLoading && !sensex ? (
              <span className="index-loading">...</span>
            ) : sensex ? (
              <span className="index-values">
                <span className="index-points">
                  {formatIndexPoints(indexValueToPoints(sensex.currentValue))}
                </span>
                <span
                  className={`index-chg ${
                    sensex.changeBps > 0
                      ? "positive"
                      : sensex.changeBps < 0
                      ? "negative"
                      : "neutral"
                  }`}
                >
                  {sensex.changeBps > 0 ? (
                    <TrendingUp className="chg-icon" />
                  ) : sensex.changeBps < 0 ? (
                    <TrendingDown className="chg-icon" />
                  ) : (
                    <Remove className="chg-icon" />
                  )}
                  {sensex.changeBps > 0 ? "+" : ""}
                  {indexChangeValueToPoints(sensex.changeValue).toFixed(2)} (
                  {sensex.changeBps > 0 ? "+" : ""}
                  {bpsToPercent(sensex.changeBps).toFixed(2)}%)
                </span>
              </span>
            ) : (
              <span className="index-empty">—</span>
            )}
          </div>
        </div>
      </div>

      {/* Right Navigation Menu */}
      <Menu />
    </header>
  );
};

export default TopBar;
