/**
 * NIVORA Support Page — Categorized Interactive Help Guides
 * Replaces dead placeholder links with real searchable answers for NIVORA's implemented features.
 */

import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";

interface HelpArticle {
  id: string;
  question: string;
  answer: string;
}

interface HelpCategory {
  id: string;
  icon: string;
  title: string;
  articles: readonly HelpArticle[];
}

const HELP_CATEGORIES: readonly HelpCategory[] = [
  {
    id: "account-otp",
    icon: "bi-envelope-check",
    title: "Account & Email OTP",
    articles: [
      {
        id: "otp-signup",
        question: "How do I create an account or sign back in?",
        answer:
          "Visit the Signup page, enter your full name and email address, click Get OTP, and enter the 6-digit verification code sent to your inbox. New emails automatically create a practice account; returning emails sign into your existing account.",
      },
      {
        id: "otp-cooldown",
        question: "Why do I see a cooldown timer before requesting a new OTP?",
        answer:
          "To prevent abuse and accidental duplicate emails, NIVORA enforces a 60-second resend cooldown. Wait for the countdown to finish and click Resend OTP if you did not receive the code.",
      },
      {
        id: "no-kyc",
        question: "Do I need PAN, Aadhaar, or bank details?",
        answer:
          "No. NIVORA is a simulated trading platform using virtual funds. Only your full name and a valid email address are needed.",
      },
    ],
  },
  {
    id: "profile-security",
    icon: "bi-person-check",
    title: "Profile & Session Security",
    articles: [
      {
        id: "change-name",
        question: "How do I change my Display Name?",
        answer:
          "Open the dashboard, click your name in the top-right navigation bar, select My Profile, enter your updated full name, and click Save Changes. Your name updates immediately and persists across sessions.",
      },
      {
        id: "existing-name",
        question: "What happens if I type a different name when signing back in?",
        answer:
          "For existing accounts, NIVORA preserves your registered display name in the database and ignores any different name typed on the signup form. Use My Profile inside the dashboard whenever you want to update your name.",
      },
      {
        id: "logout-flow",
        question: "How does session logout work?",
        answer:
          "Clicking Logout from the dashboard user menu revokes your server session, clears your HttpOnly refresh cookie, removes the in-memory access token, and redirects you back to the Signup page.",
      },
    ],
  },
  {
    id: "marketwatch-charts",
    icon: "bi-graph-up",
    title: "Marketwatch, Indices & Charts",
    articles: [
      {
        id: "watchlist-manage",
        question: "How do I search, add, remove, or reorder stocks in Marketwatch?",
        answer:
          "Use the search input at the top of the Marketwatch sidebar to find any of the 50 simulated NSE equities. Add instruments to your watchlist, remove ones you no longer follow, or reorder rows to organize your view.",
      },
      {
        id: "chart-timeframes",
        question: "Which chart timeframes and indices are supported?",
        answer:
          "Interactive TradingView candlestick charts support 1m, 5m, 15m, 1h, and 1d intervals in IST for both synthetic NIFTY 50 / SENSEX indices and all individual NSE equities.",
      },
    ],
  },
  {
    id: "orders-portfolio",
    icon: "bi-wallet2",
    title: "Simulated Orders, Portfolio & Virtual Funds",
    articles: [
      {
        id: "place-order",
        question: "How do simulated BUY and SELL orders execute?",
        answer:
          "Select any tradable equity and click BUY or SELL to open the order dialog. Enter a positive quantity and submit — the backend validates your virtual cash margin or available holdings and records the executed trade atomically.",
      },
      {
        id: "virtual-funds",
        question: "How much virtual capital do I start with?",
        answer:
          "Every new account automatically starts with ₹10,00,000 in virtual practice capital recorded in the cash ledger. Realized and unrealized P&L update automatically in Holdings, Positions, and Funds.",
      },
    ],
  },
];

export interface CreateTicketProps {
  searchQuery?: string;
  onResetSearch?: () => void;
}

function CreateTicket({
  searchQuery = "",
  onResetSearch,
}: CreateTicketProps): JSX.Element {
  const [openArticleId, setOpenArticleId] = useState<string | null>("otp-signup");

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCategories = useMemo(() => {
    if (!normalizedQuery) {
      return HELP_CATEGORIES;
    }
    return HELP_CATEGORIES.map((category) => ({
      ...category,
      articles: category.articles.filter(
        (article) =>
          category.title.toLowerCase().includes(normalizedQuery) ||
          article.question.toLowerCase().includes(normalizedQuery) ||
          article.answer.toLowerCase().includes(normalizedQuery)
      ),
    })).filter((category) => category.articles.length > 0);
  }, [normalizedQuery]);

  return (
    <section className="nivora-page-section">
      <div className="nivora-container">
        {filteredCategories.length === 0 ? (
          <div
            className="nivora-card"
            style={{ textAlign: "center", padding: "40px 24px" }}
          >
            <h2 style={{ fontSize: "1.25rem", margin: "0 0 8px" }}>
              No matching help articles found
            </h2>
            <p
              style={{
                color: "var(--nivora-text-secondary)",
                margin: "0 0 20px",
              }}
            >
              No help topics matched &ldquo;{searchQuery}&rdquo;. Try another
              keyword or browse all guides below.
            </p>
            <button
              type="button"
              className="nivora-btn nivora-btn-secondary"
              onClick={onResetSearch}
            >
              Show all topics
            </button>
          </div>
        ) : (
          <div className="nivora-card-grid-2">
            {filteredCategories.map((category) => (
              <div key={category.id} className="nivora-card">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    marginBottom: 16,
                  }}
                >
                  <div
                    className="nivora-feature-icon-box"
                    style={{ marginBottom: 0, width: 36, height: 36, fontSize: "1rem" }}
                    aria-hidden="true"
                  >
                    <i className={`bi ${category.icon}`} />
                  </div>
                  <h2 style={{ fontSize: "1.1rem", fontWeight: 600, margin: 0 }}>
                    {category.title}
                  </h2>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {category.articles.map((article) => {
                    const isExpanded =
                      normalizedQuery.length > 0 || openArticleId === article.id;
                    return (
                      <div
                        key={article.id}
                        style={{
                          borderTop: "1px solid var(--nivora-border)",
                          paddingTop: 10,
                        }}
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setOpenArticleId(
                              openArticleId === article.id ? null : article.id
                            )
                          }
                          style={{
                            width: "100%",
                            background: "none",
                            border: "none",
                            padding: "4px 0",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 10,
                            textAlign: "left",
                            fontSize: "0.92rem",
                            fontWeight: 500,
                            color: "var(--nivora-text-primary)",
                            cursor: "pointer",
                          }}
                        >
                          <span>{article.question}</span>
                          <i
                            className={`bi ${
                              isExpanded ? "bi-chevron-up" : "bi-chevron-down"
                            }`}
                            style={{ color: "var(--nivora-text-muted)", fontSize: "0.85rem" }}
                            aria-hidden="true"
                          />
                        </button>
                        {isExpanded && (
                          <p
                            style={{
                              fontSize: "0.86rem",
                              color: "var(--nivora-text-secondary)",
                              margin: "6px 0 4px",
                              lineHeight: 1.6,
                            }}
                          >
                            {article.answer}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        <div
          className="nivora-cta-banner"
          style={{ marginTop: 48, padding: "36px 24px" }}
        >
          <h2 style={{ fontSize: "1.4rem" }}>Ready to explore NIVORA?</h2>
          <p style={{ marginBottom: 20 }}>
            Jump straight into the simulated trading dashboard or review the
            full feature catalog.
          </p>
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <Link to="/signup" className="nivora-btn nivora-btn-primary">
              Start Trading
            </Link>
            <Link to="/products" className="nivora-btn nivora-btn-secondary">
              Explore Products
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

export default CreateTicket;
