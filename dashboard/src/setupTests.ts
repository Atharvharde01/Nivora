// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import "@testing-library/jest-dom";
import { cleanup } from "@testing-library/react";
import {
  AxiosError,
  AxiosHeaders,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from "axios";
import { TextDecoder, TextEncoder } from "util";
import { apiClient, resetRefreshDeduplicationForTesting } from "./api/client";

if (typeof globalThis.TextEncoder === "undefined") {
  (globalThis as unknown as { TextEncoder: typeof TextEncoder }).TextEncoder =
    TextEncoder;
}

if (typeof globalThis.TextDecoder === "undefined") {
  (globalThis as unknown as { TextDecoder: typeof TextDecoder }).TextDecoder =
    TextDecoder;
}

// Polyfill ResizeObserver for JSDOM
if (typeof window !== "undefined" && !window.ResizeObserver) {
  window.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function normalizePathname(rawUrl: string): string {
  const withoutQuery = rawUrl.split("?")[0].split("#")[0];
  try {
    if (/^https?:\/\//i.test(withoutQuery)) {
      return new URL(withoutQuery).pathname;
    }
  } catch {
    // Fall through to raw path suffix matching
  }
  return withoutQuery;
}

function isReadinessPath(rawUrl: string): boolean {
  const pathname = normalizePathname(rawUrl);
  return pathname === "/health/ready" || pathname.endsWith("/health/ready");
}

function isCsrfPath(rawUrl: string): boolean {
  const pathname = normalizePathname(rawUrl);
  return pathname === "/auth/csrf" || pathname.endsWith("/auth/csrf");
}

function createAbortError(): Error {
  const err = new Error("canceled");
  err.name = "AbortError";
  (err as Error & { code?: string }).code = "ERR_CANCELED";
  return err;
}

// Plain functions (not jest.fn) survive CRA Jest's `resetMocks: true` and prevent
// any unmocked component/AuthProvider test from opening real sockets to localhost or Render.
function defaultTestApiAdapter(
  config: InternalAxiosRequestConfig
): Promise<AxiosResponse> {
  if ((config.signal as { aborted?: boolean } | undefined)?.aborted) {
    return Promise.reject(
      new AxiosError("canceled", AxiosError.ERR_CANCELED, config)
    );
  }

  const rawUrl = config.url ?? "";
  const method = (config.method ?? "get").toUpperCase();

  if (isReadinessPath(rawUrl)) {
    return Promise.resolve({
      data: { status: "OK", database: "connected" },
      status: 200,
      statusText: "OK",
      headers: new AxiosHeaders(),
      config,
    });
  }

  if (isCsrfPath(rawUrl)) {
    const response: AxiosResponse = {
      data: {
        success: false,
        error: {
          code: "NO_SESSION",
          message: "No active session in test.",
        },
      },
      status: 401,
      statusText: "Unauthorized",
      headers: new AxiosHeaders(),
      config,
    };
    return Promise.reject(
      new AxiosError(
        "Request failed with status code 401",
        AxiosError.ERR_BAD_REQUEST,
        config,
        undefined,
        response
      )
    );
  }

  return Promise.reject(
    new AxiosError(
      `Unmocked HTTP request in test: ${method} ${rawUrl}`,
      AxiosError.ERR_NETWORK,
      config
    )
  );
}

function defaultTestFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  if (init?.signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;

  if (isReadinessPath(rawUrl)) {
    const payload = { status: "OK", database: "connected" };
    return Promise.resolve({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "content-type" ? "application/json" : null,
      },
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    } as unknown as Response);
  }

  return Promise.reject(
    new Error(`Unmocked fetch request in test: ${rawUrl}`)
  );
}

function installTestNetworkIsolation(): void {
  apiClient.defaults.adapter = defaultTestApiAdapter;
  (globalThis as unknown as { fetch: typeof fetch }).fetch = defaultTestFetch;
  if (typeof window !== "undefined") {
    (window as unknown as { fetch: typeof fetch }).fetch = defaultTestFetch;
  }
}

installTestNetworkIsolation();

beforeEach(() => {
  installTestNetworkIsolation();
});

afterEach(() => {
  cleanup();
  resetRefreshDeduplicationForTesting();
});
