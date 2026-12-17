/**
 * NIVORA Homepage — Learn by Doing Section
 */

import React from "react";
import { Link } from "react-router-dom";

const Education: React.FC = () => {
  return (
    <section className="nivora-page-section-subtle">
      <div className="nivora-container">
        <div className="nivora-split-grid">
          <div className="nivora-split-media">
            <img
              src="/media/images/education.svg"
              alt="Learn stock market workflows through practice"
              className="nivora-split-img"
              style={{ maxWidth: 360 }}
              loading="lazy"
              decoding="async"
            />
          </div>

          <div>
            <h2
              style={{
                fontSize: "var(--text-section-title)",
                fontWeight: 600,
                letterSpacing: "-0.02em",
                margin: "0 0 14px",
              }}
            >
              Learn market mechanics hands-on
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 16px",
                lineHeight: 1.65,
              }}
            >
              Understand how bid/ask spreads, market order fills, average entry
              prices, holdings valuations, and realized vs. unrealized P&amp;L
              behave across changing market conditions.
            </p>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 24px",
                lineHeight: 1.65,
              }}
            >
              Have questions about email OTP access, practice account resets, or
              dashboard modules? Browse our built-in guides anytime.
            </p>

            <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
              <Link to="/support" className="nivora-btn-link">
                Browse Help &amp; FAQs{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
              <Link to="/about" className="nivora-btn-link">
                About NIVORA{" "}
                <i className="bi bi-arrow-right" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Education;
