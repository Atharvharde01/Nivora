#!/usr/bin/env node
/**
 * NIVORA Platform — Unified Single-Origin Vercel Build & Assembly Script
 *
 * Builds both React applications into one deployable `dist/` directory so a single
 * Vercel origin serves:
 *   - Public Frontend at `/`           (`dist/index.html`, `dist/static/*`)
 *   - Trading Dashboard at `/dashboard` (`dist/dashboard/index.html`, `dist/dashboard/static/*`)
 * while root `vercel.json` reverse-proxies `/auth/*`, `/api/*`, and `/health*` to Render.
 *
 * Flags:
 *   --install-only   Install workspace dependencies via `npm ci` in frontend/ and dashboard/.
 *   --skip-install   Skip `npm ci` and run only builds + assembly + verification.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(REPO_ROOT, "frontend");
const DASHBOARD_DIR = path.join(REPO_ROOT, "dashboard");
const OUTPUT_DIR = path.join(REPO_ROOT, "dist");
const OUTPUT_DASHBOARD_DIR = path.join(OUTPUT_DIR, "dashboard");

const args = new Set(process.argv.slice(2));
const installOnly = args.has("--install-only");
const skipInstall = args.has("--skip-install");

const FORBIDDEN_BUNDLE_PATTERNS = [
  { name: "localhost URL", re: /https?:\/\/localhost:\d+/i },
  { name: "127.0.0.1 URL", re: /https?:\/\/127\.0\.0\.1:\d+/i },
  { name: "Render backend URL", re: /https?:\/\/[a-z0-9-]+\.onrender\.com/i },
  { name: "MongoDB SRV URI", re: /mongodb\+srv:\/\//i },
  { name: "Brevo API key", re: /xkeysib-[a-z0-9_-]{16,}/i },
  { name: "OTP_HMAC_SECRET", re: /\bOTP_HMAC_SECRET\b/ },
  { name: "JWT_ACCESS_SECRET", re: /\bJWT_ACCESS_SECRET\b/ },
  { name: "CSRF_SECRET", re: /\bCSRF_SECRET\b/ },
  { name: "BREVO_API_KEY", re: /\bBREVO_API_KEY\b/ },
  { name: "MONGO_URL", re: /\bMONGO_URL\b/ },
];

function runNpm(cwd, npmArgs, extraEnv = {}) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  console.log(`\n[build-vercel] (${path.basename(cwd)}) ${npmCmd} ${npmArgs.join(" ")}`);
  const result = spawnSync(npmCmd, npmArgs, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Command failed in ${path.basename(cwd)} with exit code ${result.status}`);
  }
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function verifyAssembledOutput() {
  const feIndexPath = path.join(OUTPUT_DIR, "index.html");
  const dbIndexPath = path.join(OUTPUT_DASHBOARD_DIR, "index.html");
  const dbLogoPath = path.join(OUTPUT_DASHBOARD_DIR, "nivora-logo.svg");

  for (const requiredPath of [feIndexPath, dbIndexPath, dbLogoPath]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(`Missing required assembled artifact: ${path.relative(REPO_ROOT, requiredPath)}`);
    }
  }

  const feIndexHtml = fs.readFileSync(feIndexPath, "utf8");
  const dbIndexHtml = fs.readFileSync(dbIndexPath, "utf8");

  if (!feIndexHtml.includes("/static/js/main.")) {
    throw new Error("dist/index.html does not reference /static/js/main.*");
  }
  if (!dbIndexHtml.includes("/dashboard/static/js/main.")) {
    throw new Error("dist/dashboard/index.html does not reference /dashboard/static/js/main.* (PUBLIC_URL=/dashboard failed)");
  }
  if (!dbIndexHtml.includes("/dashboard/nivora-logo.svg")) {
    throw new Error("dist/dashboard/index.html does not scope favicon/icon under /dashboard/");
  }

  const feJsFiles = fs.readdirSync(path.join(OUTPUT_DIR, "static", "js")).filter((f) => f.endsWith(".js"));
  const dbJsFiles = fs.readdirSync(path.join(OUTPUT_DASHBOARD_DIR, "static", "js")).filter((f) => f.endsWith(".js"));
  if (!feJsFiles.some((f) => f.startsWith("main."))) {
    throw new Error("Missing frontend main JS bundle in dist/static/js/");
  }
  if (!dbJsFiles.some((f) => f.startsWith("main."))) {
    throw new Error("Missing dashboard main JS bundle in dist/dashboard/static/js/");
  }

  const allFiles = listFilesRecursive(OUTPUT_DIR);
  let scannedTextFiles = 0;
  for (const file of allFiles) {
    if (!/\.(js|html|css|json)$/i.test(file) || file.endsWith(".map")) {
      continue;
    }
    const content = fs.readFileSync(file, "utf8");
    scannedTextFiles += 1;
    for (const { name, re } of FORBIDDEN_BUNDLE_PATTERNS) {
      if (re.test(content)) {
        throw new Error(
          `Forbidden ${name} detected in ${path.relative(REPO_ROOT, file)}. Aborting build.`
        );
      }
    }
  }

  console.log(
    `\n[build-vercel] Verification PASSED: ${allFiles.length} total files assembled (${scannedTextFiles} JS/HTML/CSS/JSON scanned; 0 localhost/Render/secret leaks).`
  );
  console.log(`[build-vercel] Frontend JS bundles:  ${feJsFiles.join(", ")}`);
  console.log(`[build-vercel] Dashboard JS bundles: ${dbJsFiles.length} files (${dbJsFiles.find((f) => f.startsWith("main."))})`);
}

function main() {
  if (!skipInstall) {
    runNpm(FRONTEND_DIR, ["ci"]);
    runNpm(DASHBOARD_DIR, ["ci"]);
  }

  if (installOnly) {
    console.log("\n[build-vercel] Workspace dependency install complete.");
    return;
  }

  // Force same-origin relative URLs (overriding any local developer `.env` files).
  runNpm(FRONTEND_DIR, ["run", "build"], {
    CI: "true",
    NODE_ENV: "production",
    PUBLIC_URL: "",
    REACT_APP_API_URL: "/",
    REACT_APP_DASHBOARD_URL: "/dashboard",
  });

  runNpm(DASHBOARD_DIR, ["run", "build"], {
    CI: "true",
    NODE_ENV: "production",
    PUBLIC_URL: "/dashboard",
    REACT_APP_API_URL: "/",
    REACT_APP_FRONTEND_URL: "/",
  });

  console.log("\n[build-vercel] Assembling single-origin output into dist/...");
  fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.cpSync(path.join(FRONTEND_DIR, "build"), OUTPUT_DIR, { recursive: true });

  fs.mkdirSync(OUTPUT_DASHBOARD_DIR, { recursive: true });
  fs.cpSync(path.join(DASHBOARD_DIR, "build"), OUTPUT_DASHBOARD_DIR, { recursive: true });

  verifyAssembledOutput();
}

main();
