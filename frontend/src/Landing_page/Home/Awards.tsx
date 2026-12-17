/**
 * NIVORA Homepage — Core Platform Capabilities Overview
 * Highlights genuinely implemented NIVORA features without fabricated brokerage claims.
 */

import React from "react";

const CAPABILITIES = [
  {
    icon: "bi-list-check",
    title: "Marketwatch & Watchlists",
    description:
      "Search 50 simulated NSE equities across 10 sectors, build personal watchlists, reorder items, and watch live bid/ask quotes.",
  },
  {
    icon: "bi-bar-chart-line",
    title: "Interactive Candlestick Charts",
    description:
      "Analyze synthetic NIFTY 50, SENSEX, and individual equities across five timeframes (1m, 5m, 15m, 1h, 1d) with IST timestamps.",
  },
  {
    icon: "bi-arrow-left-right",
    title: "Simulated BUY & SELL Orders",
    description:
      "Execute server-verified market buy and sell orders with cash margin validation, idempotent submission, and full order logs.",
  },
  {
    icon: "bi-wallet2",
    title: "Virtual Portfolio & Ledger",
    description:
      "Track Holdings, open Positions, executed Trades, realized and unrealized P&L, and atomic cash ledger entries in real time.",
  },
] as const;

const Awards: React.FC = () => {
  return (
    <section className="nivora-page-section">
      <div className="nivora-container">
        <div className="nivora-section-header">
          <h2>Built for realistic market practice</h2>
          <p>
            Every component on NIVORA mirrors a real trading workspace while
            keeping your learning completely risk-free.
          </p>
        </div>

        <div className="nivora-card-grid-4">
          {CAPABILITIES.map((item) => (
            <article key={item.title} className="nivora-card">
              <div className="nivora-feature-icon-box" aria-hidden="true">
                <i className={`bi ${item.icon}`} />
              </div>
              <h3>{item.title}</h3>
              <p>{item.description}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Awards;
