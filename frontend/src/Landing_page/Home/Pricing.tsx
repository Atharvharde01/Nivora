/**
 * NIVORA Homepage — Transparent Simulated Access Summary
 * Communicates honestly that NIVORA is 100% free simulated trading with virtual funds.
 */

import React from "react";
import { Link } from "react-router-dom";

const Pricing: React.FC = () => {
  return (
    <section className="nivora-page-section">
      <div className="nivora-container">
        <div className="nivora-split-grid">
          <div>
            <span className="nivora-badge nivora-badge-success" style={{ marginBottom: 14 }}>
              100% Free Simulated Trading
            </span>
            <h2
              style={{
                fontSize: "var(--text-section-title)",
                fontWeight: 600,
                letterSpacing: "-0.02em",
                margin: "0 0 14px",
              }}
            >
              Zero fees. Zero real-money risk.
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 20px",
                lineHeight: 1.65,
              }}
            >
              NIVORA has no brokerage charges, account maintenance fees, or paid
              tiers. Every feature in the practice dashboard is available at ₹0
              using virtual funds.
            </p>
            <Link to="/pricing" className="nivora-btn-link">
              View what&apos;s included{" "}
              <i className="bi bi-arrow-right" aria-hidden="true" />
            </Link>
          </div>

          <div className="nivora-card-grid-2">
            <div className="nivora-metric-box">
              <div className="nivora-metric-value">₹0</div>
              <div className="nivora-metric-label">Platform &amp; Order Fees</div>
              <p className="nivora-metric-caption">
                Free account signup, simulated orders, charts, and portfolio
                tracking.
              </p>
            </div>
            <div className="nivora-metric-box">
              <div className="nivora-metric-value">₹10L</div>
              <div className="nivora-metric-label">Virtual Starting Capital</div>
              <p className="nivora-metric-caption">
                Automatic ₹10,00,000 practice account with atomic cash ledger
                history.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Pricing;
