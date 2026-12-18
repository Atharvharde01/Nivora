/**
 * NIVORA Public Website — Typed Authentication API Client
 * Communicates with the backend on port 5000 using credentialed requests so
 * the browser receives and stores the HttpOnly refresh token cookie and XSRF-TOKEN cookie.
 * NEVER stores tokens in localStorage or sessionStorage.
 */

import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from "axios";
import {
  configureFrontendBackendReadinessBaseUrl,
  ensureFrontendBackendReady,
  FrontendBackendUnavailableError,
  isFrontendBackendReadyFresh,
  markFrontendBackendActivity,
  markFrontendBackendPossiblySleeping,
  resetFrontendBackendReadinessForTesting,
} from "./backendReadiness";

export const DEFAULT_API_URL = "http://localhost:5000";
export const DEFAULT_DASHBOARD_URL = "http://localhost:3001";
export const AUTH_API_TIMEOUT_MS = 12000;
export const OTP_REQUEST_TIMEOUT_MS = 25000;
export const OTP_VERIFY_TIMEOUT_MS = 20000;
export const DEFAULT_RESEND_COOLDOWN_SECONDS = 60;

export const TERMS_VERSION = "1.0";
export const PRIVACY_VERSION = "1.0";

export function resolveFrontendApiBaseUrl(
  rawEnvUrl: string | undefined,
  nodeEnv: string | undefined
): string {
  if (rawEnvUrl && rawEnvUrl.trim().length > 0) {
    return rawEnvUrl.trim().replace(/\/+$/, "");
  }
  return nodeEnv === "production" ? "" : DEFAULT_API_URL;
}

export function resolveDashboardUrl(
  rawEnvUrl: string | undefined,
  nodeEnv: string | undefined
): string {
  if (rawEnvUrl && rawEnvUrl.trim().length > 0) {
    const normalized = rawEnvUrl.trim().replace(/\/+$/, "");
    return normalized || "/dashboard";
  }
  return nodeEnv === "production" ? "/dashboard" : DEFAULT_DASHBOARD_URL;
}

// Inline literal check lets CRA/Terser dead-code-eliminate localhost fallbacks in production builds.
export const apiBaseURL = process.env.REACT_APP_API_URL
  ? process.env.REACT_APP_API_URL.trim().replace(/\/+$/, "")
  : process.env.NODE_ENV === "production"
  ? ""
  : DEFAULT_API_URL;

export const dashboardURL = process.env.REACT_APP_DASHBOARD_URL
  ? process.env.REACT_APP_DASHBOARD_URL.trim().replace(/\/+$/, "") || "/dashboard"
  : process.env.NODE_ENV === "production"
  ? "/dashboard"
  : DEFAULT_DASHBOARD_URL;

configureFrontendBackendReadinessBaseUrl(apiBaseURL);

export const authHttpClient: AxiosInstance = axios.create({
  baseURL: apiBaseURL,
  timeout: AUTH_API_TIMEOUT_MS,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);

function isHealthUrl(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  const pathname = url.split("?")[0] || "";
  return pathname === "/health" || pathname.startsWith("/health/");
}

authHttpClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const pathname = (config.url || "").split("?")[0] || "";
    if (
      typeof config.timeout !== "number" ||
      config.timeout === AUTH_API_TIMEOUT_MS
    ) {
      if (pathname === "/auth/otp/request") {
        config.timeout = OTP_REQUEST_TIMEOUT_MS;
      } else if (pathname === "/auth/otp/verify") {
        config.timeout = OTP_VERIFY_TIMEOUT_MS;
      }
    }

    if (isHealthUrl(config.url) || isFrontendBackendReadyFresh()) {
      return config;
    }

    return ensureFrontendBackendReady().then(() => config);
  },
  (error: unknown) => Promise.reject(error)
);

// Never automatically retry POST /auth/otp/request or /auth/otp/verify to prevent duplicate OTPs.
authHttpClient.interceptors.response.use(
  (response) => {
    markFrontendBackendActivity();
    return response;
  },
  (error: unknown) => {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      if (
        (typeof status === "number" && TRANSIENT_GATEWAY_STATUSES.has(status)) ||
        error.code === "ECONNABORTED" ||
        error.code === "ETIMEDOUT" ||
        !error.response
      ) {
        markFrontendBackendPossiblySleeping();
      } else if (typeof status === "number" && status >= 200 && status < 500) {
        markFrontendBackendActivity();
      }
    }
    return Promise.reject(error);
  }
);

export interface SignupConsentsPayload {
  acceptTerms: boolean;
  acceptPrivacy: boolean;
  acceptSimulationDisclosure: boolean;
  termsVersion: string;
  privacyVersion: string;
}

export interface OtpRequestResponse {
  success: boolean;
  message: string;
  resendCooldownSeconds?: number;
}

export interface OtpVerifyPayload {
  email: string;
  otp: string;
  displayName?: string;
  consents?: SignupConsentsPayload;
}

export interface AuthenticatedUserSummary {
  id: string;
  userId?: string;
  email: string;
  emailVerifiedAt?: string;
  displayName?: string;
  status: string;
  onboardingCompleted: boolean;
}

export interface OtpVerifyResponse {
  success: boolean;
  isNewUser?: boolean;
  user: AuthenticatedUserSummary;
  session: {
    id: string;
    status: string;
    idleExpiresAt: string;
    absoluteExpiresAt: string;
  };
  accessToken: string;
  csrfToken?: string;
}

interface BackendErrorEnvelope {
  success?: false;
  error?: {
    code?: string;
    message?: string;
    details?: {
      retryAfterSeconds?: number;
      [key: string]: unknown;
    };
  };
}

export class AuthClientError extends Error {
  public readonly code: string;
  public readonly status?: number;
  public readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    code = "AUTH_REQUEST_FAILED",
    status?: number,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "AuthClientError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function extractAuthClientError(err: unknown, fallbackMessage: string): AuthClientError {
  if (err instanceof AuthClientError) {
    return err;
  }

  if (err instanceof FrontendBackendUnavailableError) {
    return new AuthClientError(err.message, "BACKEND_UNAVAILABLE", 503);
  }

  if (axios.isAxiosError(err)) {
    const axiosErr = err as AxiosError<BackendErrorEnvelope>;
    const status = axiosErr.response?.status;
    const envelope = axiosErr.response?.data?.error;

    if (envelope?.message) {
      const retryVal = envelope.details?.retryAfterSeconds;
      return new AuthClientError(
        envelope.message,
        envelope.code || "AUTH_REQUEST_FAILED",
        status,
        typeof retryVal === "number" && retryVal > 0 ? retryVal : undefined
      );
    }

    if (axiosErr.code === "ECONNABORTED" || axiosErr.code === "ETIMEDOUT") {
      return new AuthClientError(
        "The request timed out. Please check your connection and try again.",
        "REQUEST_TIMEOUT",
        status
      );
    }

    if (!axiosErr.response) {
      return new AuthClientError(
        "Unable to reach the NIVORA server. Please ensure the backend service is running and try again.",
        "NETWORK_ERROR"
      );
    }
  }

  if (err instanceof Error && err.message) {
    return new AuthClientError(err.message, "AUTH_REQUEST_FAILED");
  }

  return new AuthClientError(fallbackMessage, "AUTH_REQUEST_FAILED");
}

const inflightOtpRequests = new Map<string, Promise<OtpRequestResponse>>();

export function resetFrontendAuthClientForTesting(
  options?: Parameters<typeof resetFrontendBackendReadinessForTesting>[0]
): void {
  inflightOtpRequests.clear();
  resetFrontendBackendReadinessForTesting(options);
}

export const FrontendAuthApi = {
  /**
   * POST /auth/otp/request
   * Requests a 6-digit single-use verification code sent via Brevo email.
   * Coalesces duplicate concurrent requests for the same normalized email and never auto-retries.
   */
  requestOtp(email: string): Promise<OtpRequestResponse> {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = inflightOtpRequests.get(normalizedEmail);
    if (existing) {
      return existing;
    }

    const requestPromise = (async (): Promise<OtpRequestResponse> => {
      try {
        const response = await authHttpClient.post<OtpRequestResponse>(
          "/auth/otp/request",
          { email: normalizedEmail }
        );
        return response.data;
      } catch (err: unknown) {
        throw extractAuthClientError(
          err,
          "Unable to send verification code. Please try again."
        );
      }
    })();

    const trackedPromise = requestPromise.finally(() => {
      if (inflightOtpRequests.get(normalizedEmail) === trackedPromise) {
        inflightOtpRequests.delete(normalizedEmail);
      }
    });

    inflightOtpRequests.set(normalizedEmail, trackedPromise);
    return trackedPromise;
  },

  /**
   * POST /auth/otp/verify
   * Verifies the 6-digit email OTP, provisions/resolves the user and practice account,
   * and sets the HttpOnly refresh_token + XSRF-TOKEN cookies on the browser.
   */
  async verifyOtp(payload: OtpVerifyPayload): Promise<OtpVerifyResponse> {
    try {
      const trimmedDisplayName =
        typeof payload.displayName === "string"
          ? payload.displayName.trim()
          : "";
      const response = await authHttpClient.post<OtpVerifyResponse>(
        "/auth/otp/verify",
        {
          email: payload.email.trim().toLowerCase(),
          otp: payload.otp.trim(),
          ...(trimmedDisplayName ? { displayName: trimmedDisplayName } : {}),
          ...(payload.consents ? { consents: payload.consents } : {}),
        }
      );
      return response.data;
    } catch (err: unknown) {
      throw extractAuthClientError(
        err,
        "Verification failed. Please check your code and try again."
      );
    }
  },
};
