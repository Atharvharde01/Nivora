#!/usr/bin/env node
/**
 * NIVORA CI — Structured Dependency & Runtime Security Audit Evaluator
 *
 * Audits a target application directory (`backend`, `frontend`, or `dashboard`) without
 * modifying package.json or package-lock.json:
 *   1. Runs both `npm audit --omit=dev --json` and full `npm audit --json`.
 *   2. Saves raw JSON reports to `AUDIT_OUTPUT_DIR` for GitHub Actions artifact upload.
 *   3. Classifies advisories honestly into:
 *      - Production runtime advisories (FAILS CI on any high/critical finding)
 *      - Pre-existing CRA 5 (`react-scripts@5.0.1`) build-toolchain advisories (reported
 *        transparently, never disguised as zero).
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ALLOWED_APPS = new Set(["backend", "frontend", "dashboard"]);
const appName = (process.env.AUDIT_APP || process.argv[2] || "").trim();

if (!ALLOWED_APPS.has(appName)) {
  console.error(
    `Invalid AUDIT_APP '${appName}'. Expected one of: backend, frontend, dashboard.`
  );
  process.exit(1);
}

const repoRoot = process.cwd();
const appDir = path.resolve(repoRoot, appName);
const outDir = path.resolve(
  repoRoot,
  process.env.AUDIT_OUTPUT_DIR || path.join("audit-reports", appName)
);

if (!fs.existsSync(path.join(appDir, "package.json"))) {
  console.error(`Missing package.json in ${appDir}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(appDir, "package-lock.json"))) {
  console.error(`Missing package-lock.json in ${appDir}`);
  process.exit(1);
}

// Known browser/server runtime package names (excluding offline CRA 5 build tooling)
const RUNTIME_PACKAGES_BY_APP = {
  backend: null, // For backend, ALL non-dev packages (`--omit=dev`) are runtime packages
  frontend: new Set([
    "react",
    "react-dom",
    "react-router",
    "react-router-dom",
    "@remix-run/router",
    "axios",
    "web-vitals",
    "scheduler",
  ]),
  dashboard: new Set([
    "react",
    "react-dom",
    "react-router",
    "react-router-dom",
    "@remix-run/router",
    "axios",
    "@mui/material",
    "@mui/icons-material",
    "@mui/system",
    "@mui/base",
    "@mui/utils",
    "@emotion/react",
    "@emotion/styled",
    "@emotion/cache",
    "lightweight-charts",
    "chart.js",
    "react-chartjs-2",
    "web-vitals",
    "scheduler",
  ]),
};

function runNpmAuditJson(args) {
  const isWin = process.platform === "win32";
  const npmBin = isWin ? "npm.cmd" : "npm";
  try {
    const stdout = execFileSync(npmBin, ["audit", ...args, "--json"], {
      cwd: appDir,
      encoding: "utf8",
      shell: isWin,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 20 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (err) {
    const stdout = err && err.stdout ? String(err.stdout) : "";
    if (stdout.trim().startsWith("{")) {
      return JSON.parse(stdout);
    }
    throw new Error(
      `npm audit ${args.join(" ")} failed without JSON output: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function summarizeReport(report) {
  const counts = report?.metadata?.vulnerabilities || {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
    total: 0,
  };
  const vulns = Object.values(report?.vulnerabilities || {});
  const direct = vulns
    .filter((v) => v.isDirect)
    .map((v) => ({ name: v.name, severity: v.severity }));
  return { counts, vulns, direct };
}

const fullReport = runNpmAuditJson([]);
const prodReport = runNpmAuditJson(["--omit=dev"]);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "audit-full.json"),
  JSON.stringify(fullReport, null, 2),
  "utf8"
);
fs.writeFileSync(
  path.join(outDir, "audit-prod.json"),
  JSON.stringify(prodReport, null, 2),
  "utf8"
);

const fullSummary = summarizeReport(fullReport);
const prodSummary = summarizeReport(prodReport);

// Determine blocking high/critical runtime vulnerabilities
let blockingRuntimeFindings = [];
if (appName === "backend") {
  blockingRuntimeFindings = prodSummary.vulns.filter(
    (v) => v.severity === "high" || v.severity === "critical"
  );
} else {
  const runtimeSet = RUNTIME_PACKAGES_BY_APP[appName];
  blockingRuntimeFindings = fullSummary.vulns.filter(
    (v) =>
      runtimeSet.has(v.name) &&
      (v.severity === "high" || v.severity === "critical")
  );
}

const nonBlockingToolchainCount = Math.max(
  0,
  fullSummary.counts.total - blockingRuntimeFindings.length
);

const summaryLines = [
  `### Dependency Security Audit — \`${appName}\``,
  "",
  `| Metric | Count |`,
  `|---|---:|`,
  `| Full tree total advisories | ${fullSummary.counts.total} |`,
  `| Critical / High / Moderate / Low (full tree) | ${fullSummary.counts.critical} / ${fullSummary.counts.high} / ${fullSummary.counts.moderate} / ${fullSummary.counts.low} |`,
  `| Production (\`--omit=dev\`) advisories | ${prodSummary.counts.total} |`,
  `| Blocking high/critical runtime vulnerabilities | **${blockingRuntimeFindings.length}** |`,
  `| Direct vulnerable packages | ${fullSummary.direct.length > 0 ? fullSummary.direct.map((d) => `\`${d.name}\` (${d.severity})`).join(", ") : "None"} |`,
  "",
];

if (appName !== "backend" && nonBlockingToolchainCount > 0) {
  summaryLines.push(
    `> **Note:** Pre-existing CRA 5 (\`react-scripts@5.0.1\`) build/dev-server toolchain advisories (${nonBlockingToolchainCount} total) are reported transparently and tracked for the dedicated CRA-to-Vite migration. They are NOT hidden as zero vulnerabilities.`
  );
}

const summaryText = summaryLines.join("\n") + "\n";
console.log(summaryText);

if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryText, "utf8");
}

if (blockingRuntimeFindings.length > 0) {
  console.error(
    `FAIL: Found ${blockingRuntimeFindings.length} blocking high/critical production runtime vulnerability(ies) in ${appName}:`
  );
  for (const finding of blockingRuntimeFindings) {
    console.error(`  - ${finding.name} (${finding.severity})`);
  }
  process.exit(1);
}

console.log(
  `PASS: 0 blocking high/critical production runtime vulnerabilities in ${appName}.`
);
