/**
 * NIVORA Public Website — Global Footer
 * Consistent NIVORA branding, clean functional links via React Router,
 * and transparent simulated-trading disclosure (no brokerage/SEBI claims).
 */

import React from "react";
import { Link } from "react-router-dom";
import NivoraLogo from "../components/NivoraLogo";

const Footer: React.FC = () => {
  return (
    <footer className="nivora-footer" role="contentinfo">
      <div className="nivora-container">
        <div className="nivora-footer-grid">
          <div>
            <Link to="/" className="nivora-nav-brand" aria-label="NIVORA Home">
              <NivoraLogo size="sm" showTagline />
            </Link>
            <p className="nivora-footer-desc">
              A simulated Indian stock-trading platform designed to help you
              explore equity markets, practice order execution, and track
              virtual portfolios without risking real capital.
            </p>
            <p className="nivora-footer-copy">
              &copy; {new Date().getFullYear()} NIVORA. Educational &amp;
              Simulated Trading Platform.
            </p>
          </div>

          <div className="nivora-footer-col">
            <h3>Platform</h3>
            <ul className="nivora-footer-links">
              <li>
                <Link to="/">Home</Link>
              </li>
              <li>
                <Link to="/products">Products</Link>
              </li>
              <li>
                <Link to="/pricing">Pricing</Link>
              </li>
              <li>
                <Link to="/about">About NIVORA</Link>
              </li>
            </ul>
          </div>

          <div className="nivora-footer-col">
            <h3>Account</h3>
            <ul className="nivora-footer-links">
              <li>
                <Link to="/signup">Start Trading</Link>
              </li>
              <li>
                <Link to="/signup">Email OTP Sign-in</Link>
              </li>
              <li>
                <Link to="/pricing">Virtual Practice Capital</Link>
              </li>
            </ul>
          </div>

          <div className="nivora-footer-col">
            <h3>Help &amp; Guides</h3>
            <ul className="nivora-footer-links">
              <li>
                <Link to="/support">Support &amp; FAQs</Link>
              </li>
              <li>
                <Link to="/products">Dashboard Features</Link>
              </li>
              <li>
                <Link to="/about">Simulated Market Disclosure</Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="nivora-footer-disclaimer">
          <p>
            <strong>Simulated Trading Notice:</strong> NIVORA is an educational
            and practice trading platform. All equity quotes, synthetic NIFTY 50
            and SENSEX index values, candlestick charts, order executions,
            holdings, and portfolio balances are simulated using virtual funds.
          </p>
          <p>
            NIVORA is not a registered stock broker, depository participant, or
            investment advisor. No real money, live exchange orders, demat
            accounts, or securities are involved.
          </p>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
