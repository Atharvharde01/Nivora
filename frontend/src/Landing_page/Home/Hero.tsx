/**
 * NIVORA Homepage — Hero Section
 * Clearly introduces NIVORA as a simulated Indian stock-trading platform with virtual funds.
 */

import React from "react";
import { Link } from "react-router-dom";

const Hero: React.FC = () => {
  return (
    <section className="nivora-hero">
      <div className="nivora-container">
        <div className="nivora-hero-grid">
          <div>
            <span className="nivora-eyebrow">
              <i className="bi bi-graph-up-arrow" aria-hidden="true" />
              Trade. Learn. Evolve.
            </span>

            <h1 className="nivora-hero-title">
              Practice Indian stock trading with zero financial risk
            </h1>

            <p className="nivora-hero-subtitle">
              NIVORA is a simulated trading platform where you can explore NSE
              equities, monitor synthetic NIFTY 50 and SENSEX indices, analyze
              interactive candlestick charts, and place simulated trades using
              virtual funds.
            </p>

            <div className="nivora-hero-cta-row">
              <Link
                to="/signup"
                className="nivora-btn nivora-btn-primary nivora-btn-lg"
              >
                Start Trading
              </Link>
              <Link
                to="/products"
                className="nivora-btn nivora-btn-secondary nivora-btn-lg"
              >
                Explore Platform
              </Link>
            </div>

            <div className="nivora-hero-trust-strip">
              <span className="nivora-hero-trust-item">
                <i className="bi bi-check-circle-fill" aria-hidden="true" />
                ₹10,00,000 virtual capital
              </span>
              <span className="nivora-hero-trust-item">
                <i className="bi bi-check-circle-fill" aria-hidden="true" />
                Passwordless email OTP
              </span>
              <span className="nivora-hero-trust-item">
                <i className="bi bi-check-circle-fill" aria-hidden="true" />
                No PAN, bank, or KYC needed
              </span>
            </div>
          </div>

          <div className="nivora-hero-media">
            <img
              className="nivora-hero-illustration"
              src="/media/images/open-account/account_open.svg"
              alt="NIVORA simulated trading dashboard preview"
              decoding="async"
            />
          </div>
        </div>
      </div>
    </section>
  );
};

export default Hero;
