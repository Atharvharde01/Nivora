/**
 * NIVORA Trading Platform — Primary Navigation Menu
 * Handles route navigation, responsive mobile nav menu, authenticated user display name,
 * user profile dropdown (My Profile, Public Website, Logout), outside toast, and server logout.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  CheckCircleOutline,
  Close as CloseIcon,
  KeyboardArrowDown,
  Logout as LogoutIcon,
  ManageAccountsOutlined,
  Menu as MenuIcon,
  OpenInNew,
  PersonOutline,
} from "@mui/icons-material";
import { useAuth } from "../context/AuthContext";
import { frontendURL } from "../api/client";
import { AuthUserDto } from "../api/types";
import {
  getUserAvatarInitials,
  getUserDisplayName,
} from "../utils/userDisplay";
import ProfileModal from "./ProfileModal";

const PROFILE_TOAST_DURATION_MS = 4000;

export const Menu: React.FC = () => {
  const { isAuthenticated, user, logout, isLoggingOut } = useAuth();
  const [isMenuOpen, setIsMenuOpen] = useState<boolean>(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState<boolean>(false);
  const [isProfileOpen, setIsProfileOpen] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const menuWrapperRef = useRef<HTMLDivElement | null>(null);
  const navContainerRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { pathname } = useLocation();

  const displayLabel = getUserDisplayName(user);
  const initials = getUserAvatarInitials(user);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setIsMobileNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    return () => {
      clearToastTimer();
    };
  }, [clearToastTimer]);

  useEffect(() => {
    if (!isMenuOpen && !isMobileNavOpen) {
      return;
    }
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        isMenuOpen &&
        menuWrapperRef.current &&
        !menuWrapperRef.current.contains(target)
      ) {
        setIsMenuOpen(false);
      }
      if (
        isMobileNavOpen &&
        navContainerRef.current &&
        !navContainerRef.current.contains(target)
      ) {
        setIsMobileNavOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsMenuOpen(false);
        setIsMobileNavOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMenuOpen, isMobileNavOpen]);

  const handleOpenProfile = () => {
    setIsMenuOpen(false);
    setIsProfileOpen(true);
  };

  const handleProfileSaved = (updatedUser: AuthUserDto) => {
    clearToastTimer();
    const updatedName = updatedUser.displayName?.trim();
    setToastMessage(
      updatedName
        ? `Display name updated to ${updatedName}.`
        : "Your profile has been updated."
    );
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, PROFILE_TOAST_DURATION_MS);
  };

  const handleDismissToast = () => {
    clearToastTimer();
    setToastMessage(null);
  };

  const handleLogoutClick = () => {
    setIsMenuOpen(false);
    setIsMobileNavOpen(false);
    clearToastTimer();
    setToastMessage(null);
    void logout();
  };

  const closeMobileNav = () => setIsMobileNavOpen(false);

  return (
    <>
      <nav
        className="menu-container"
        aria-label="Main Navigation"
        ref={navContainerRef}
      >
        <ul
          id="dashboard-primary-nav"
          className={`nav-links ${isMobileNavOpen ? "mobile-open" : ""}`}
          data-testid="dashboard-nav-links"
        >
          <li>
            <NavLink
              to="/"
              end
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Dashboard
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/markets"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Markets
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/orders"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Orders
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/trades"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Trades
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/holdings"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Holdings
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/positions"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Positions
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/funds"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Funds
            </NavLink>
          </li>
          <li>
            <NavLink
              to="/apps"
              onClick={closeMobileNav}
              className={({ isActive }) =>
                isActive ? "nav-link active" : "nav-link"
              }
            >
              Apps
            </NavLink>
          </li>
        </ul>

        <div className="nav-divider" />

        {/* Mobile Navigation Toggle (shown on <= 1100px) */}
        <button
          type="button"
          className="mobile-nav-toggle"
          onClick={() => setIsMobileNavOpen((prev) => !prev)}
          aria-label="Toggle dashboard navigation"
          aria-expanded={isMobileNavOpen}
          aria-controls="dashboard-primary-nav"
        >
          {isMobileNavOpen ? (
            <CloseIcon sx={{ fontSize: 19 }} />
          ) : (
            <MenuIcon sx={{ fontSize: 19 }} />
          )}
        </button>

        {/* Authenticated User Profile Menu */}
        <div className="nav-session" ref={menuWrapperRef}>
          {isAuthenticated ? (
            <div className="user-menu-wrapper">
              <button
                type="button"
                className="profile user-menu-trigger"
                onClick={() => setIsMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={isMenuOpen}
                aria-label={`Account menu for ${displayLabel}`}
                data-testid="user-profile-indicator"
              >
                <div
                  className="avatar"
                  aria-hidden="true"
                  data-testid="user-avatar-initials"
                >
                  <span>{initials}</span>
                </div>
                <span
                  className="username"
                  data-testid="user-display-name"
                  style={{
                    maxWidth: 160,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {displayLabel}
                </span>
                <KeyboardArrowDown
                  sx={{ fontSize: 16, color: "#64748b" }}
                  aria-hidden="true"
                />
              </button>

              {isMenuOpen && (
                <div
                  className="user-menu-dropdown"
                  role="menu"
                  aria-label="User Account Menu"
                  data-testid="user-menu-dropdown"
                >
                  <div className="user-menu-header">
                    <div className="user-menu-avatar-lg" aria-hidden="true">
                      {initials}
                    </div>
                    <div className="user-menu-identity">
                      <span className="user-menu-name">{displayLabel}</span>
                    </div>
                  </div>

                  <div className="user-menu-divider" />

                  <button
                    type="button"
                    role="menuitem"
                    className="user-menu-item"
                    onClick={handleOpenProfile}
                  >
                    <ManageAccountsOutlined sx={{ fontSize: 18 }} />
                    <span>My Profile</span>
                  </button>

                  <a
                    href={frontendURL}
                    role="menuitem"
                    className="user-menu-item user-menu-link"
                    onClick={() => setIsMenuOpen(false)}
                  >
                    <OpenInNew sx={{ fontSize: 17 }} />
                    <span>Public Website</span>
                  </a>

                  <button
                    type="button"
                    role="menuitem"
                    className="user-menu-item danger"
                    onClick={handleLogoutClick}
                    disabled={isLoggingOut}
                  >
                    <LogoutIcon sx={{ fontSize: 18 }} />
                    <span>{isLoggingOut ? "Signing out..." : "Logout"}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="profile" data-testid="user-profile-indicator">
              <div className="avatar" aria-hidden="true">
                <PersonOutline sx={{ fontSize: 18 }} />
              </div>
              <span className="username">{displayLabel}</span>
            </div>
          )}
        </div>
      </nav>

      <ProfileModal
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        onSuccess={handleProfileSaved}
      />

      {toastMessage && (
        <div
          className="profile-toast"
          role="status"
          aria-live="polite"
          data-testid="profile-success-toast"
        >
          <CheckCircleOutline
            sx={{ fontSize: 18, color: "#059669", flexShrink: 0 }}
          />
          <span className="profile-toast-text">{toastMessage}</span>
          <button
            type="button"
            className="profile-toast-close"
            onClick={handleDismissToast}
            aria-label="Dismiss notification"
          >
            <CloseIcon sx={{ fontSize: 16 }} />
          </button>
        </div>
      )}
    </>
  );
};

export default Menu;
