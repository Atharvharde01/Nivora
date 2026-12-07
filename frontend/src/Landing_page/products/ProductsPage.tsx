/**
 * NIVORA Products Page — Showcases ONLY Implemented Platform Modules
 */

import React from "react";
import Hero from "./Hero";
import LeftSection from "./LeftSection";
import RightSection from "./RightSection";
import Universe from "./Universe";

function ProductsPage(): JSX.Element {
  return (
    <>
      <Hero />
      <LeftSection
        imageURL="/media/images/open-account/stocks-acop.svg"
        badge="Marketwatch"
        productName="Marketwatch & Custom Watchlists"
        productDescription="Search 50 simulated NSE equities across major sectors, curate your personal watchlist, reorder instruments, and monitor live simulated bid, ask, and last traded prices."
        highlights={[
          "Instant search across NSE equity instruments",
          "Add, remove, and reorder watchlist items with rollback safety",
          "Quick BUY, SELL, and chart selection right from each row",
        ]}
        ctaLabel="Open Marketwatch"
        ctaTo="/signup"
      />
      <RightSection
        imageURL="/media/images/open-account/mf-acop.svg"
        badge="Charting & Indices"
        productName="Synthetic Indices & Candlestick Charts"
        productDescription="Track synthetic NIFTY 50 and SENSEX benchmarks alongside individual stocks using interactive TradingView Lightweight Charts across five timeframes."
        highlights={[
          "1m, 5m, 15m, 1h, and 1d candlestick intervals with IST formatting",
          "Constituent-weighted NIFTY 50 and SENSEX index explorer",
          "Live OHLC legend and responsive crosshair inspection",
        ]}
        ctaLabel="Explore Charts"
        ctaTo="/signup"
      />
      <LeftSection
        imageURL="/media/images/open-account/ipo-acop.svg"
        badge="Execution Engine"
        productName="Simulated BUY & SELL Market Orders"
        productDescription="Place simulated market buy and sell orders backed by server-side execution pricing, idempotency protection, cash margin validation, and complete order history."
        highlights={[
          "Server-authoritative ask/bid execution pricing in integer paise",
          "Duplicate-submission protection with Idempotency-Key headers",
          "Complete filterable Orders and executed Trades audit trail",
        ]}
        ctaLabel="Practice Trading"
        ctaTo="/signup"
      />
      <RightSection
        imageURL="/media/images/open-account/fo-acop.svg"
        badge="Portfolio & Ledger"
        productName="Holdings, Positions & Virtual Funds"
        productDescription="Monitor open holdings, average entry prices, unrealized and realized P&L, and available virtual cash balance backed by an atomic practice-account ledger."
        highlights={[
          "Automatic ₹10,00,000 initial virtual funding on account creation",
          "Real-time portfolio valuation using live simulated market quotes",
          "Practice account reset support with ledger continuity",
        ]}
        ctaLabel="Start with Virtual Capital"
        ctaTo="/signup"
      />
      <Universe />
    </>
  );
}

export default ProductsPage;
