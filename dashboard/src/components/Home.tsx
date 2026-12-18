/**
 * NIVORA Trading Platform — Application Shell
 * Wraps the entire trading workspace inside AuthProvider + ProtectedRoute.
 * Coordinates responsive Marketwatch drawer toggle between TopBar and Dashboard.
 */

import React, { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { AuthProvider } from "../context/AuthContext";
import { MarketProvider } from "../context/MarketContext";
import { PortfolioProvider } from "../context/PortfolioContext";
import ProtectedRoute from "./ProtectedRoute";
import TopBar from "./TopBar";
import Dashboard from "./Dashboard";
import OrderActionWindow from "./OrderActionWindow";
import { useBackendReadiness } from "../utils/backendReadiness";

export interface HomeProps {
  onRedirectToSignup?: (url: string) => void;
}

const AuthenticatedShell: React.FC = () => {
  const [isWatchlistOpen, setIsWatchlistOpen] = useState<boolean>(false);
  const readiness = useBackendReadiness();
  const { pathname } = useLocation();
  const previousPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    if (previousPathnameRef.current !== pathname) {
      previousPathnameRef.current = pathname;
      setIsWatchlistOpen(false);
    }
  }, [pathname]);

  const showWakeBanner =
    readiness.status === "connecting" || readiness.status === "waking";

  return (
    <div className="nivora-shell">
      <TopBar
        isWatchlistOpen={isWatchlistOpen}
        onToggleWatchlist={() => setIsWatchlistOpen((prev) => !prev)}
      />
      {showWakeBanner && readiness.message && (
        <div
          className="backend-status-banner"
          role="status"
          aria-live="polite"
          data-testid="backend-readiness-banner"
        >
          <span className="spinner-ring spinner-ring-sm" aria-hidden="true" />
          <span>{readiness.message}</span>
        </div>
      )}
      <Dashboard
        isWatchlistOpen={isWatchlistOpen}
        onCloseWatchlist={() => setIsWatchlistOpen(false)}
      />
      <OrderActionWindow />
    </div>
  );
};

export const Home: React.FC<HomeProps> = ({ onRedirectToSignup }) => {
  return (
    <AuthProvider onRedirectToSignup={onRedirectToSignup}>
      <ProtectedRoute onRedirectToSignup={onRedirectToSignup}>
        <MarketProvider>
          <PortfolioProvider>
            <AuthenticatedShell />
          </PortfolioProvider>
        </MarketProvider>
      </ProtectedRoute>
    </AuthProvider>
  );
};

export default Home;
