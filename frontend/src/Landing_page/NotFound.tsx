import React from "react";
import { Link } from "react-router-dom";

const NotFound: React.FC = () => {
  return (
    <section className="nivora-page-section">
      <div className="nivora-container" style={{ textAlign: "center", maxWidth: 560 }}>
        <span className="nivora-eyebrow">404 — Page Not Found</span>
        <h1
          style={{
            fontSize: "var(--text-section-title)",
            fontWeight: 700,
            margin: "0 0 12px",
          }}
        >
          We couldn&apos;t find that page
        </h1>
        <p style={{ color: "var(--nivora-text-secondary)", marginBottom: 28 }}>
          The link you followed may have moved or does not exist. Return to the
          NIVORA homepage or sign in to open your practice trading dashboard.
        </p>
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <Link to="/" className="nivora-btn nivora-btn-secondary">
            Back to Home
          </Link>
          <Link to="/signup" className="nivora-btn nivora-btn-primary">
            Start Trading
          </Link>
        </div>
      </div>
    </section>
  );
};

export default NotFound;
