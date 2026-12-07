/**
 * NIVORA Brand Identity Component
 * Consistent geometric emblem, wordmark, and optional "Trade. Learn. Evolve." tagline
 * across Navbar, Footer, Signup, and public landing pages.
 */

import React from "react";

export type NivoraLogoSize = "sm" | "md" | "lg";
export type NivoraLogoVariant = "light" | "dark";

export interface NivoraLogoProps {
  size?: NivoraLogoSize;
  variant?: NivoraLogoVariant;
  showTagline?: boolean;
  className?: string;
}

const SIZE_MAP: Record<NivoraLogoSize, { height: number; fontSize: string; tagSize: string }> = {
  sm: { height: 26, fontSize: "1.05rem", tagSize: "0.68rem" },
  md: { height: 32, fontSize: "1.22rem", tagSize: "0.72rem" },
  lg: { height: 38, fontSize: "1.4rem", tagSize: "0.78rem" },
};

export const NivoraLogo: React.FC<NivoraLogoProps> = ({
  size = "md",
  variant = "light",
  showTagline = false,
  className = "",
}) => {
  const { height, fontSize, tagSize } = SIZE_MAP[size];
  const isDark = variant === "dark";

  return (
    <span
      className={`nivora-brand-lockup ${isDark ? "nivora-brand-dark" : ""} ${className}`.trim()}
      data-testid="nivora-logo"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 36 36"
        width={height}
        height={height}
        fill="none"
        aria-hidden="true"
        className="nivora-brand-emblem"
      >
        <defs>
          <linearGradient
            id={`nivora-emblem-grad-${size}-${variant}`}
            x1="4"
            y1="32"
            x2="32"
            y2="4"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#1D4ED8" />
            <stop offset="55%" stopColor="#2563EB" />
            <stop offset="100%" stopColor="#0EA5E9" />
          </linearGradient>
          <linearGradient
            id={`nivora-dot-grad-${size}-${variant}`}
            x1="24"
            y1="4"
            x2="32"
            y2="12"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
        </defs>
        <rect
          x="1.5"
          y="1.5"
          width="33"
          height="33"
          rx="8.5"
          fill={isDark ? "#1E293B" : "#EFF6FF"}
          stroke={isDark ? "#334155" : "#DBEAFE"}
          strokeWidth="1.2"
        />
        <rect x="9.2" y="9.5" width="4.4" height="17" rx="2.2" fill={isDark ? "#60A5FA" : "#1E40AF"} />
        <path
          d="M11.4 10.7L24.2 25.3"
          stroke={`url(#nivora-emblem-grad-${size}-${variant})`}
          strokeWidth="4.4"
          strokeLinecap="round"
        />
        <rect x="22" y="9.5" width="4.4" height="17" rx="2.2" fill={isDark ? "#38BDF8" : "#2563EB"} />
        <circle cx="29" cy="8.5" r="3" fill={`url(#nivora-dot-grad-${size}-${variant})`} />
      </svg>

      <span className="nivora-brand-text-wrap">
        <span
          className="nivora-brand-wordmark"
          style={{
            fontSize,
            color: isDark ? "#F8FAFC" : "#0F172A",
          }}
        >
          NIVORA
        </span>
        {showTagline && (
          <span
            className="nivora-brand-tagline"
            style={{
              fontSize: tagSize,
              color: isDark ? "#94A3B8" : "#64748B",
            }}
          >
            Trade. Learn. Evolve.
          </span>
        )}
      </span>
    </span>
  );
};

export default NivoraLogo;
