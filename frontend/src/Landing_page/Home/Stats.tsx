/**
 * NIVORA Homepage — Platform Architecture & Learning Pillars
 */

import React from "react";
import { Link } from "react-router-dom";

const PILLARS = [
  {
    title: "Practice with virtual capital",
    description:
      "Every new account automatically starts with one active practice account funded with ₹10,00,000 in virtual cash so you can test order sizing and portfolio discipline safely.",
  },
  {
    title: "Continuous simulated market engine",
    description:
      "Explore realistic price ticks, bid/ask spreads, constituent-weighted NIFTY 50 and SENSEX benchmarks, and deterministic historical candles.",
  },
  {
    title: "Atomic server-authoritative accounting",
    description:
      "Orders, executed trades, average buy prices, cash deductions, and realized/unrealized P&L are calculated in integer paise on the backend for full consistency.",
  },
  {
    title: "Passwordless security by default",
    description:
      "Sign up and sign back in using 6-digit single-use email OTP codes backed by rotating HttpOnly refresh cookies and CSRF protection.",
  },
] as const;

const Stats: React.FC = () => {
  return (
    <section className="nivora-page-section-subtle">
      <div className="nivora-container">
        <div className="nivora-split-grid">
          <div>
            <h2
              style={{
                fontSize: "var(--text-section-title)",
                fontWeight: 600,
                letterSpacing: "-0.02em",
                margin: "0 0 28px",
              }}
            >
              A disciplined environment to build trading habits
            </h2>

            <div className="nivora-pillar-list">
              {PILLARS.map((pillar) => (
                <div key={pillar.title} className="nivora-pillar-item">
                  <h3>{pillar.title}</h3>
                  <p>{pillar.description}</p>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="nivora-split-media" style={{ marginBottom: 24 }}>
              <img
                src="/media/images/open-account/acop-benefits.svg"
                alt="NIVORA simulated trading benefits"
                className="nivora-split-img"
                loading="lazy"
                decoding="async"
              />
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "center",
                gap: 24,
                flexWrap: "wrap",
              }}
            >
              <Link to="/products" className="nivora-btn-link">
                Explore platform features{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
              <Link to="/signup" className="nivora-btn-link">
                Open your practice account{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Stats;
