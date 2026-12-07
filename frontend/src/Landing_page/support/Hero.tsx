/**
 * NIVORA Support Page — Searchable Help Hero
 * Live client-side filtering across NIVORA help topics (zero dead links or fake phone/email info).
 */

import React from "react";

const QUICK_TOPICS = [
  "Email OTP",
  "Display Name",
  "Virtual Funds",
  "BUY / SELL",
  "Charts",
  "Logout",
] as const;

export interface SupportHeroProps {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
}

function Hero({ searchQuery = "", onSearchChange }: SupportHeroProps): JSX.Element {
  return (
    <section className="nivora-support-hero">
      <div className="nivora-container">
        <h1>NIVORA Help Center</h1>
        <p>
          Search answers about passwordless email OTP access, simulated trading,
          virtual practice accounts, charts, and profile settings.
        </p>

        <div className="nivora-support-search-wrap">
          <i
            className="bi bi-search nivora-support-search-icon"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search NIVORA help topics"
            placeholder="Search help topics (e.g., OTP, virtual funds, display name, orders)..."
            className="nivora-support-search-input"
            value={searchQuery}
            onChange={(e) => onSearchChange?.(e.target.value)}
          />
        </div>

        <div className="nivora-support-quick-tags" aria-label="Popular topics">
          {QUICK_TOPICS.map((topic) => (
            <button
              key={topic}
              type="button"
              className="nivora-support-tag-btn"
              onClick={() => onSearchChange?.(topic)}
            >
              {topic}
            </button>
          ))}
          {searchQuery && (
            <button
              type="button"
              className="nivora-support-tag-btn"
              onClick={() => onSearchChange?.("")}
            >
              Clear filter
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export default Hero;
