/**
 * NIVORA Products Page — Security & Platform Architecture Highlights
 * Replaces third-party Zerodha partner grid with real implemented NIVORA platform modules.
 */

import React from "react";
import { Link } from "react-router-dom";

const PLATFORM_MODULES = [
  {
    icon: "bi-shield-check",
    title: "Passwordless Email OTP",
    description:
      "Single-use 6-digit email verification codes with HMAC hashing, rate limiting, and zero password storage.",
  },
  {
    icon: "bi-key",
    title: "Rotating Session Cookies",
    description:
      "Short-lived in-memory JWT access tokens paired with HttpOnly rotating refresh cookies and CSRF validation.",
  },
  {
    icon: "bi-person-badge",
    title: "Profile & Display Name",
    description:
      "Manage your trader display name directly from the dashboard profile dialog with immediate session sync.",
  },
  {
    icon: "bi-activity",
    title: "24×7 Market Simulator",
    description:
      "Continuous synthetic price ticks and candle updates built on Asia/Kolkata trading-day boundaries.",
  },
  {
    icon: "bi-journal-check",
    title: "Immutable Cash Ledger",
    description:
      "Every credit, buy debit, and sell proceeds entry is recorded atomically in integer paise without float drift.",
  },
  {
    icon: "bi-phone",
    title: "Responsive Workspace",
    description:
      "Access Marketwatch, charts, trading dialogs, and portfolio views cleanly across desktop, tablet, and mobile.",
  },
] as const;

function Universe(): JSX.Element {
  return (
    <section className="nivora-page-section-subtle">
      <div className="nivora-container">
        <div className="nivora-section-header">
          <h2>Built on a complete modern trading stack</h2>
          <p>
            Every layer of NIVORA — from authentication to ledger accounting —
            is built to work together seamlessly.
          </p>
        </div>

        <div className="nivora-card-grid-3" style={{ marginBottom: 40 }}>
          {PLATFORM_MODULES.map((mod) => (
            <article key={mod.title} className="nivora-card">
              <div className="nivora-feature-icon-box" aria-hidden="true">
                <i className={`bi ${mod.icon}`} />
              </div>
              <h3>{mod.title}</h3>
              <p>{mod.description}</p>
            </article>
          ))}
        </div>

        <div style={{ textAlign: "center" }}>
          <Link to="/signup" className="nivora-btn nivora-btn-primary nivora-btn-lg">
            Start Trading for Free
          </Link>
        </div>
      </div>
    </section>
  );
}

export default Universe;
