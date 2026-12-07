/**
 * NIVORA About Page — Mission & Platform Overview
 * Explains what NIVORA is, what problem it addresses, and how simulated trading works.
 */

import React from "react";
import { Link } from "react-router-dom";

function Hero(): JSX.Element {
  return (
    <>
      <section className="nivora-page-banner">
        <div className="nivora-container">
          <span className="nivora-eyebrow">About NIVORA</span>
          <h1>Practice equity markets before risking real capital</h1>
          <p>
            NIVORA is a simulated Indian stock-trading platform built to help
            learners and aspiring traders understand market mechanics, order
            execution, and portfolio tracking in a safe, virtual workspace.
          </p>
        </div>
      </section>

      <section className="nivora-page-section">
        <div className="nivora-container">
          <div className="nivora-split-grid" style={{ alignItems: "start" }}>
            <div>
              <h2
                style={{
                  fontSize: "var(--text-section-title)",
                  fontWeight: 600,
                  margin: "0 0 16px",
                }}
              >
                Why NIVORA exists
              </h2>
              <p
                style={{
                  color: "var(--nivora-text-secondary)",
                  marginBottom: 16,
                  lineHeight: 1.7,
                }}
              >
                Many new participants enter equity markets without a realistic
                place to practice reading candlestick charts, managing
                watchlists, checking bid/ask prices, or understanding how BUY
                and SELL orders affect cash margins and average holdings cost.
              </p>
              <p
                style={{
                  color: "var(--nivora-text-secondary)",
                  marginBottom: 0,
                  lineHeight: 1.7,
                }}
              >
                NIVORA bridges that gap by pairing a professional
                trading-terminal interface with a continuous simulated market
                engine and atomic virtual cash accounting — without brokerage
                onboarding paperwork or financial downside.
              </p>
            </div>

            <div>
              <h2
                style={{
                  fontSize: "var(--text-section-title)",
                  fontWeight: 600,
                  margin: "0 0 16px",
                }}
              >
                How the simulation works
              </h2>
              <ul className="nivora-check-list" style={{ marginTop: 0 }}>
                <li>
                  <i className="bi bi-check-circle-fill" aria-hidden="true" />
                  <span>
                    <strong>Virtual Practice Capital:</strong> Each account
                    receives ₹10,00,000 in simulated cash managed via an
                    immutable ledger.
                  </span>
                </li>
                <li>
                  <i className="bi bi-check-circle-fill" aria-hidden="true" />
                  <span>
                    <strong>Synthetic Benchmarks &amp; Equities:</strong>{" "}
                    Explore 50 simulated NSE equities and constituent-weighted
                    NIFTY 50 &amp; SENSEX indices with 5 chart timeframes.
                  </span>
                </li>
                <li>
                  <i className="bi bi-check-circle-fill" aria-hidden="true" />
                  <span>
                    <strong>Full Portfolio Visibility:</strong> Inspect live
                    Orders, executed Trades, Holdings, Positions, and Funds in
                    one workspace.
                  </span>
                </li>
                <li>
                  <i className="bi bi-check-circle-fill" aria-hidden="true" />
                  <span>
                    <strong>Strictly Educational:</strong> All market data and
                    orders are simulated. NIVORA does not execute live exchange
                    trades or handle real funds.
                  </span>
                </li>
              </ul>

              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <Link to="/products" className="nivora-btn nivora-btn-secondary">
                  Explore Features
                </Link>
                <Link to="/signup" className="nivora-btn nivora-btn-primary">
                  Start Trading
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

export default Hero;
