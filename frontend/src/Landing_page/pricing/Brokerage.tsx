/**
 * NIVORA Pricing Page — What Is Included & Simulated Disclosure
 */

import React from "react";
import { Link } from "react-router-dom";

const INCLUDED_FEATURES = [
  "Unified passwordless Email OTP account creation and sign-in",
  "One active virtual Practice Account funded with ₹10,00,000 in simulated cash",
  "Custom Marketwatch with search, add, remove, and reorder across 50 simulated NSE equities",
  "Synthetic NIFTY 50 and SENSEX indices with constituent breakdowns",
  "Interactive TradingView candlestick charts across 1m, 5m, 15m, 1h, and 1d intervals",
  "Simulated BUY and SELL market order execution with cash margin checks",
  "Real-time Orders, Trades, Holdings, Positions, and Virtual Funds views",
  "Profile display name management and secure server-backed logout",
] as const;

function Brokerage(): JSX.Element {
  return (
    <section className="nivora-page-section-subtle">
      <div className="nivora-container">
        <div className="nivora-split-grid" style={{ alignItems: "start" }}>
          <div className="nivora-card">
            <h2
              style={{
                fontSize: "1.35rem",
                fontWeight: 600,
                margin: "0 0 12px",
              }}
            >
              Everything included at ₹0
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 16px",
              }}
            >
              Every registered user receives full access to all implemented
              NIVORA capabilities without paywalls or premium tiers:
            </p>
            <ul className="nivora-check-list" style={{ marginBottom: 0 }}>
              {INCLUDED_FEATURES.map((feature) => (
                <li key={feature}>
                  <i className="bi bi-check-circle-fill" aria-hidden="true" />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="nivora-card">
            <h2
              style={{
                fontSize: "1.35rem",
                fontWeight: 600,
                margin: "0 0 12px",
              }}
            >
              Simulated trading clarity
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 14px",
                lineHeight: 1.65,
              }}
            >
              Because NIVORA operates strictly as a virtual simulation platform,
              no brokerage charges, STT, GST, exchange transaction fees, or DP
              charges are levied on simulated orders.
            </p>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 22px",
                lineHeight: 1.65,
              }}
            >
              All cash balances and order valuations are virtual and exist
              exclusively for practice and learning.
            </p>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <Link to="/products" className="nivora-btn-link">
                Review platform features{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
              <Link to="/support" className="nivora-btn-link">
                Read Support FAQs{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default Brokerage;
