/**
 * NIVORA About Page — Creator & Project Context
 * Honest project attribution without invented brokerage history or broken links.
 */

import React from "react";
import { Link } from "react-router-dom";

function Team(): JSX.Element {
  return (
    <section className="nivora-page-section-subtle">
      <div className="nivora-container">
        <div className="nivora-section-header">
          <h2>Built with engineering rigor</h2>
          <p>
            Designed as a full-stack trading simulation platform combining
            financial accounting invariants with a responsive modern interface.
          </p>
        </div>

        <div className="nivora-split-grid">
          <div style={{ textAlign: "center" }}>
            <img
              src="/media/images/Atharv.jpeg"
              alt="Atharv Harde — Creator of NIVORA"
              className="nivora-team-avatar"
              loading="lazy"
              decoding="async"
            />
            <h3
              style={{
                fontSize: "1.2rem",
                fontWeight: 600,
                margin: "0 0 4px",
              }}
            >
              Atharv Harde
            </h3>
            <p
              style={{
                fontSize: "0.9rem",
                color: "var(--nivora-text-muted)",
                margin: 0,
              }}
            >
              Creator &amp; Lead Developer, NIVORA
            </p>
          </div>

          <div>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                marginBottom: 16,
                lineHeight: 1.7,
              }}
            >
              NIVORA was built to demonstrate how modern retail trading
              platforms work end-to-end — from passwordless email OTP sessions
              and CSRF protection to continuous synthetic candle generation,
              integer-paise financial ledgers, and real-time portfolio
              valuations.
            </p>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                marginBottom: 22,
                lineHeight: 1.7,
              }}
            >
              Every part of the stack — Express + TypeScript + MongoDB backend,
              public React web experience, and interactive trading dashboard —
              is engineered for clarity, correctness, and hands-on learning.
            </p>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
              <Link to="/" className="nivora-btn-link">
                Homepage
              </Link>
              <Link to="/products" className="nivora-btn-link">
                Platform Features
              </Link>
              <Link to="/support" className="nivora-btn-link">
                Support &amp; FAQs
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default Team;
