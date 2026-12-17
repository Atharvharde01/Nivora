/**
 * NIVORA Public Website — Primary Navigation Bar
 * Consistent NIVORA brand lockup, clear section navigation, primary "Start Trading" CTA
 * directing to unified `/signup`, and accessible responsive mobile drawer.
 */

import React, { useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import NivoraLogo from "../components/NivoraLogo";

const NAV_ITEMS = [
  { to: "/", label: "Home", end: true },
  { to: "/about", label: "About", end: false },
  { to: "/products", label: "Products", end: false },
  { to: "/pricing", label: "Pricing", end: false },
  { to: "/support", label: "Support", end: false },
] as const;

const Navbar: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const { pathname } = useLocation();

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileMenuOpen]);

  return (
    <header className="nivora-navbar" role="banner">
      <div className="nivora-container nivora-navbar-inner">
        <Link to="/" className="nivora-nav-brand" aria-label="NIVORA Home">
          <NivoraLogo size="md" />
        </Link>

        {/* Desktop Navigation */}
        <nav className="nivora-nav-desktop" aria-label="Primary Navigation">
          <ul className="nivora-nav-list">
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    isActive ? "nivora-nav-link active" : "nivora-nav-link"
                  }
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>

          <div className="nivora-nav-actions">
            <Link
              to="/signup"
              className="nivora-btn nivora-btn-primary nivora-nav-cta"
            >
              Start Trading
            </Link>
          </div>
        </nav>

        {/* Mobile Menu Toggle */}
        <button
          type="button"
          className="nivora-mobile-toggle"
          aria-label="Toggle navigation menu"
          aria-expanded={mobileMenuOpen}
          aria-controls="nivora-mobile-nav-drawer"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
        >
          <i
            className={mobileMenuOpen ? "bi bi-x-lg" : "bi bi-list"}
            aria-hidden="true"
          />
        </button>
      </div>

      {/* Mobile Navigation Drawer */}
      <div
        id="nivora-mobile-nav-drawer"
        className={`nivora-mobile-drawer ${mobileMenuOpen ? "open" : ""}`}
        data-testid="mobile-nav-drawer"
      >
        <nav aria-label="Mobile Navigation">
          <ul className="nivora-mobile-nav-list">
            {NAV_ITEMS.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    isActive ? "nivora-nav-link active" : "nivora-nav-link"
                  }
                  onClick={() => setMobileMenuOpen(false)}
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>

          <Link
            to="/signup"
            className="nivora-btn nivora-btn-primary"
            style={{ width: "100%" }}
            onClick={() => setMobileMenuOpen(false)}
          >
            Start Trading
          </Link>
        </nav>
      </div>
    </header>
  );
};

export default Navbar;
