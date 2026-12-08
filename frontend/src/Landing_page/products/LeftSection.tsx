/**
 * NIVORA Products Page — Media-Left Feature Section
 */

import React from "react";
import { Link } from "react-router-dom";

export interface LeftSectionProps {
  imageURL: string;
  productName: string;
  productDescription: string;
  badge?: string;
  highlights?: readonly string[];
  ctaLabel?: string;
  ctaTo?: string;
}

function LeftSection({
  imageURL,
  productName,
  productDescription,
  badge,
  highlights = [],
  ctaLabel = "Try in Dashboard",
  ctaTo = "/signup",
}: LeftSectionProps): JSX.Element {
  return (
    <section className="nivora-product-row">
      <div className="nivora-container">
        <div className="nivora-split-grid">
          <div className="nivora-split-media">
            <img
              src={imageURL}
              alt={productName}
              className="nivora-product-illustration"
              loading="lazy"
              decoding="async"
            />
          </div>

          <div>
            {badge && (
              <span
                className="nivora-badge nivora-badge-primary"
                style={{ marginBottom: 12 }}
              >
                {badge}
              </span>
            )}
            <h2
              style={{
                fontSize: "var(--text-section-title)",
                fontWeight: 600,
                margin: "0 0 12px",
              }}
            >
              {productName}
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 16px",
                lineHeight: 1.65,
              }}
            >
              {productDescription}
            </p>
            {highlights.length > 0 && (
              <ul className="nivora-check-list">
                {highlights.map((item) => (
                  <li key={item}>
                    <i className="bi bi-check-circle-fill" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link to={ctaTo} className="nivora-btn-link">
              {ctaLabel} <i className="bi bi-arrow-right" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

export default LeftSection;
