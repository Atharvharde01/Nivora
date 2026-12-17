/**
 * NIVORA Pricing Page — Honest Simulated Trading Access Overview
 * No invented brokerage fees, commissions, or paid subscriptions.
 */

import React from "react";

const PRICING_HIGHLIGHTS = [
  {
    value: "₹0",
    title: "Account Opening & Maintenance",
    description:
      "Sign up with your name and email address using passwordless OTP. Zero signup fees and zero annual maintenance charges.",
  },
  {
    value: "₹0",
    title: "Simulated Orders & Charts",
    description:
      "Place unlimited simulated BUY and SELL market orders across 50 NSE equities and inspect all five candlestick timeframes free of cost.",
  },
  {
    value: "₹10,00,000",
    title: "Virtual Practice Capital",
    description:
      "Every new account is automatically provisioned with one active virtual practice account funded with ₹10,00,000 in simulated cash.",
  },
] as const;

function Hero(): JSX.Element {
  return (
    <>
      <section className="nivora-page-banner">
        <div className="nivora-container">
          <span className="nivora-badge nivora-badge-success" style={{ marginBottom: 14 }}>
            Free Educational &amp; Practice Access
          </span>
          <h1>Simple, transparent simulated trading — completely free</h1>
          <p>
            NIVORA is a simulated stock-trading platform using virtual funds.
            There are no brokerage fees, commissions, subscriptions, or hidden
            charges.
          </p>
        </div>
      </section>

      <section className="nivora-page-section">
        <div className="nivora-container">
          <div className="nivora-card-grid-3">
            {PRICING_HIGHLIGHTS.map((item) => (
              <div key={item.title} className="nivora-metric-box">
                <div className="nivora-metric-value">{item.value}</div>
                <div className="nivora-metric-label">{item.title}</div>
                <p className="nivora-metric-caption">{item.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}

export default Hero;
