/**
 * NIVORA Public Website — Shared Call-to-Action Banner
 * Directs prospective and returning users to the unified `/signup` OTP experience.
 */

import React from "react";
import { Link } from "react-router-dom";

const OpenAccount: React.FC = () => {
  return (
    <section className="nivora-page-section">
      <div className="nivora-container">
        <div className="nivora-cta-banner">
          <h2>Start practicing on NIVORA today</h2>
          <p>
            Create a free simulated account with passwordless email OTP, receive
            ₹10,00,000 in virtual practice capital, and explore the trading
            dashboard right away.
          </p>
          <Link to="/signup" className="nivora-btn nivora-btn-primary nivora-btn-lg">
            Start Trading
          </Link>
        </div>
      </div>
    </section>
  );
};

export default OpenAccount;
