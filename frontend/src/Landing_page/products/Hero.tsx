/**
 * NIVORA Products Page — Hero Header
 */

import React from "react";
import { Link } from "react-router-dom";

function Hero(): JSX.Element {
  return (
    <section className="nivora-page-banner">
      <div className="nivora-container">
        <span className="nivora-eyebrow">Platform Capabilities</span>
        <h1>Everything inside the NIVORA trading workspace</h1>
        <p>
          Explore the implemented tools that power simulated trading on NIVORA —
          from Marketwatch and multi-timeframe candlestick charts to atomic
          virtual portfolio tracking.
        </p>
        <div style={{ marginTop: 24 }}>
          <Link to="/signup" className="nivora-btn nivora-btn-primary nivora-btn-lg">
            Start Trading
          </Link>
        </div>
      </div>
    </section>
  );
}

export default Hero;
