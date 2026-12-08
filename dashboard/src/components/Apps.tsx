/**
 * NIVORA Trading Platform — Apps & Platform Services View
 * Market simulation telemetry and NIVORA platform overview.
 */

import React from "react";
import { Code, Speed } from "@mui/icons-material";
import { frontendURL } from "../api/client";

export const Apps: React.FC = () => {
  return (
    <div className="view-container">
      <div className="view-header">
        <h2 className="view-title">Apps &amp; Platform Services</h2>
        <p className="view-subtitle">
          Market simulation telemetry and NIVORA platform integrations
        </p>
      </div>

      <div className="apps-grid" data-testid="apps-services-grid">
        {/* SIMULATION ENGINE CARD */}
        <div className="app-card" data-testid="app-card-simulation">
          <div className="app-card-header">
            <Speed sx={{ fontSize: 28, color: "#EA580C" }} />
            <div>
              <h3 className="app-card-title">Market Simulation Engine</h3>
              <span className="app-badge">24x7 Engine</span>
            </div>
          </div>
          <p className="app-card-desc">
            Continuous synthetic tick and candle generator operating on Asia/Kolkata day boundaries.
          </p>
          <div className="app-card-footer">
            <span className="api-status-pill online">Continuous Active</span>
          </div>
        </div>

        {/* PLATFORM STATUS CARD */}
        <div className="app-card" data-testid="app-card-platform">
          <div className="app-card-header">
            <Code sx={{ fontSize: 28, color: "#8B5CF6" }} />
            <div>
              <h3 className="app-card-title">NIVORA Platform</h3>
              <span className="app-badge">Integrated</span>
            </div>
          </div>
          <p className="app-card-desc">
            Passwordless email OTP authentication, interactive candlestick charts, Marketwatch, and atomic virtual portfolio ledger.
          </p>
          <div className="app-card-footer">
            <span className="api-status-pill online">Live</span>
            <a
              href={frontendURL}
              className="btn btn-blue"
              style={{ textDecoration: "none" }}
            >
              Public Website
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Apps;
