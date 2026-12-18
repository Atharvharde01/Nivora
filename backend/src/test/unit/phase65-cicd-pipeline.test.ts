import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import yaml from "yaml";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const WORKFLOWS_DIR = path.join(REPO_ROOT, ".github", "workflows");
const CI_SCRIPTS_DIR = path.join(REPO_ROOT, ".github", "scripts");

const EXPECTED_WORKFLOWS = [
  "ci.yml",
  "dependency-audit.yml",
  "staging-deploy.yml",
  "production-deploy.yml",
] as const;

const EXPECTED_CI_SCRIPTS = [
  "ci-dependency-audit.mjs",
  "deployment-smoke-test.mjs",
] as const;

describe("Phase 6.5 — CI/CD Workflows, Security Gates & Deployment Config Audit", () => {
  it("parses all 4 GitHub Actions workflows and enforces SHA pinning, minimal permissions, and zero shell injection", () => {
    for (const fileName of EXPECTED_WORKFLOWS) {
      const fullPath = path.join(WORKFLOWS_DIR, fileName);
      assert.ok(fs.existsSync(fullPath), `Missing workflow: ${fileName}`);

      const raw = fs.readFileSync(fullPath, "utf8");
      const parsed = yaml.parse(raw) as Record<string, any>;
      assert.ok(parsed && typeof parsed === "object", `${fileName} must parse as YAML object`);

      // 1. No pull_request_target anywhere
      assert.equal(
        parsed.on?.pull_request_target,
        undefined,
        `${fileName} must never use privileged pull_request_target trigger`
      );

      // 2. Minimal top-level GITHUB_TOKEN permissions
      assert.deepEqual(
        parsed.permissions,
        { contents: "read" },
        `${fileName} must declare minimal top-level permissions: contents: read`
      );

      // 3. Concurrency group defined
      assert.ok(parsed.concurrency?.group, `${fileName} must define a concurrency group`);
      if (fileName.includes("deploy")) {
        assert.equal(
          parsed.concurrency["cancel-in-progress"],
          false,
          `${fileName} must not cancel in-progress deployments`
        );
      }

      // 4. Inspect every job and step
      const jobs = parsed.jobs as Record<string, any>;
      assert.ok(jobs && Object.keys(jobs).length > 0, `${fileName} must define jobs`);

      for (const [jobName, job] of Object.entries(jobs)) {
        if (job.uses) {
          assert.ok(
            String(job.uses).startsWith("./.github/workflows/"),
            `${fileName}:${jobName} reusable workflow must be local`
          );
          continue;
        }

        assert.deepEqual(
          job.permissions,
          { contents: "read" },
          `${fileName}:${jobName} must explicitly restrict permissions to contents: read`
        );

        for (const step of job.steps || []) {
          if (step.uses) {
            const usesStr = String(step.uses);
            assert.match(
              usesStr,
              /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/,
              `${fileName}:${jobName} action '${usesStr}' must be pinned to a full 40-char commit SHA`
            );
          }

          if (typeof step.run === "string") {
            assert.ok(
              !step.run.includes("${{ secrets."),
              `${fileName}:${jobName} must never interpolate secrets directly into run scripts`
            );
            assert.ok(
              !step.run.includes("${{ inputs."),
              `${fileName}:${jobName} must pass workflow inputs via env vars, not inline shell interpolation`
            );
          }
        }
      }
    }
  });

  it("enforces mandatory CI + security gates and strict main-only approval safeguards on deploy workflows", () => {
    const stagingRaw = fs.readFileSync(path.join(WORKFLOWS_DIR, "staging-deploy.yml"), "utf8");
    const staging = yaml.parse(stagingRaw) as Record<string, any>;

    assert.ok(staging.on?.workflow_dispatch !== undefined, "staging-deploy must support manual dispatch");
    assert.equal(staging.on?.push, undefined, "staging-deploy must not deploy automatically on push");
    assert.equal(staging.on?.pull_request, undefined, "staging-deploy must not run on pull requests");
    assert.equal(staging.jobs["deploy-backend-staging"].environment, "staging");
    assert.deepEqual(staging.jobs["deploy-backend-staging"].needs, ["ci-gates", "security-gate"]);
    assert.ok(stagingRaw.includes("RENDER_STAGING_DEPLOY_HOOK_URL"));

    const prodRaw = fs.readFileSync(path.join(WORKFLOWS_DIR, "production-deploy.yml"), "utf8");
    const prod = yaml.parse(prodRaw) as Record<string, any>;

    assert.ok(prod.on?.workflow_dispatch !== undefined, "production-deploy must be manual workflow_dispatch only");
    assert.equal(prod.on?.push, undefined, "production-deploy must never trigger automatically on push");
    assert.equal(prod.on?.pull_request, undefined, "production-deploy must never run on pull requests");
    assert.ok(prodRaw.includes("refs/heads/main"), "production-deploy must strictly require refs/heads/main");
    assert.ok(prodRaw.includes("DEPLOY-PRODUCTION"), "production-deploy must require explicit confirmation string");
    assert.equal(prod.jobs["deploy-backend-production"].environment, "production");
    assert.deepEqual(prod.jobs["deploy-backend-production"].needs, ["ci-gates", "security-gate"]);
    assert.equal(
      prod.jobs["production-read-only-smoke-tests"].steps.at(-1).env.SMOKE_MODE,
      "production"
    );
    assert.equal(
      prod.jobs["production-read-only-smoke-tests"].steps.at(-1).env.SMOKE_ALLOW_STAGING_TRADING,
      "false"
    );
  });

  it("validates root Vercel Services config, per-service SPA rewrites, and top-level security headers", () => {
    const cfgPath = path.join(REPO_ROOT, "vercel.json");
    assert.ok(fs.existsSync(cfgPath), "Missing root vercel.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));

    assert.equal(cfg.experimentalServices, undefined, "Must use services, not deprecated experimentalServices");
    for (const forbiddenTopLevel of [
      "framework",
      "installCommand",
      "buildCommand",
      "devCommand",
      "ignoreCommand",
      "outputDirectory",
      "functions",
    ]) {
      assert.equal(
        cfg[forbiddenTopLevel],
        undefined,
        `Top-level '${forbiddenTopLevel}' is invalid in Vercel Services mode`
      );
    }

    for (const [svcName, expectedBuild] of [
      ["frontend", "npm run build"],
      ["dashboard", "PUBLIC_URL=/dashboard npm run build"],
    ] as const) {
      const svc = cfg.services?.[svcName];
      assert.ok(svc, `Missing services.${svcName} in root vercel.json`);
      assert.equal(svc.root, svcName);
      assert.equal(svc.framework, "create-react-app");
      assert.equal(svc.installCommand, "npm ci");
      assert.equal(svc.buildCommand, expectedBuild);
      assert.equal(svc.outputDirectory, "build");
      assert.ok(
        Array.isArray(svc.rewrites) &&
          svc.rewrites.some((r: any) => r.destination === "/index.html"),
        `services.${svcName} must configure SPA fallback rewrite to /index.html`
      );
      if (svcName === "dashboard") {
        const sources = svc.rewrites.map((r: any) => r.source);
        const fallbackIdx = svc.rewrites.findIndex((r: any) => r.destination === "/index.html");
        for (const assetSrc of [
          "/dashboard/static/:path*",
          "/dashboard/asset-manifest.json",
          "/dashboard/nivora-logo.svg",
          "/dashboard/logo.png",
          "/dashboard/robots.txt",
        ]) {
          const idx = sources.indexOf(assetSrc);
          assert.ok(
            idx !== -1 && idx < fallbackIdx,
            `services.dashboard must rewrite ${assetSrc} before the SPA fallback`
          );
        }
      }
      assert.ok(
        !fs.existsSync(path.join(REPO_ROOT, svcName, "vercel.json")),
        `Remove standalone ${svcName}/vercel.json to prevent conflict with root Vercel Services`
      );
    }

    assert.ok(
      !fs.existsSync(path.join(REPO_ROOT, "scripts", "build-vercel.mjs")),
      "Obsolete scripts/build-vercel.mjs should be removed after migrating to Vercel Services"
    );

    const globalHeaders = (cfg.headers || []).find((h: any) => h.source === "/(.*)")?.headers || [];
    const headerKeys = new Set(globalHeaders.map((h: any) => h.key));
    assert.ok(headerKeys.has("X-Content-Type-Options"));
    assert.ok(headerKeys.has("X-Frame-Options"));
    assert.ok(headerKeys.has("Referrer-Policy"));
  });

  it("verifies tracked CI/CD workflows, helper scripts, and vercel.json exist without leaking live credentials", () => {
    const secretPattern =
      /mongodb\+srv:\/\/[^<\s]+:[^<\s]+@|xkeysib-[a-zA-Z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY/;

    const filesToScan = [
      ...EXPECTED_WORKFLOWS.map((name) => ({
        label: `.github/workflows/${name}`,
        fullPath: path.join(WORKFLOWS_DIR, name),
      })),
      ...EXPECTED_CI_SCRIPTS.map((name) => ({
        label: `.github/scripts/${name}`,
        fullPath: path.join(CI_SCRIPTS_DIR, name),
      })),
      {
        label: "vercel.json",
        fullPath: path.join(REPO_ROOT, "vercel.json"),
      },
    ];

    for (const file of filesToScan) {
      assert.ok(fs.existsSync(file.fullPath), `Missing CI/CD file: ${file.label}`);
      const content = fs.readFileSync(file.fullPath, "utf8");
      assert.ok(content.trim().length > 100, `${file.label} appears unexpectedly empty`);
      assert.ok(
        !secretPattern.test(content),
        `Potential real credential found in ${file.label}`
      );
    }

    // Ensure workflows only invoke tracked .github/scripts/* helpers, never local-only scripts/*
    for (const workflowName of EXPECTED_WORKFLOWS) {
      const content = fs.readFileSync(path.join(WORKFLOWS_DIR, workflowName), "utf8");
      assert.ok(
        !/(?<!\.github\/)scripts\/(?:ci-dependency-audit|deployment-smoke-test)\.mjs/.test(
          content
        ),
        `${workflowName} must reference .github/scripts/* instead of local-only scripts/*`
      );
    }
  });

  it("verifies deployment-smoke-test.mjs fails closed on unhealthy /health/ready or missing SPA routes", async () => {
    const smokeModuleUrl = pathToFileURL(
      path.join(CI_SCRIPTS_DIR, "deployment-smoke-test.mjs")
    ).href;
    const { runDeploymentSmokeTests } = await import(smokeModuleUrl);

    const mockServer = http.createServer((req, res) => {
      if (req.url === "/health/live") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "OK", uptime: 12.5 }));
        return;
      }
      if (req.url === "/health/ready" || req.url === "/health") {
        // Simulate unhealthy DB to prove fail-closed gate
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ERROR", database: "disconnected" }));
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const port = (mockServer.address() as any).port;
    const mockUrl = `http://127.0.0.1:${port}`;

    try {
      const result = await runDeploymentSmokeTests({
        mode: "staging",
        backendUrl: mockUrl,
        dashboardUrl: mockUrl,
      });
      assert.ok(result.failedCount > 0, "Smoke runner must report failures on 503 readiness and 404 SPA routes");
      assert.ok(
        result.results.some((r: any) => !r.passed && r.name.includes("/health/ready")),
        "Expected /health/ready failure to be recorded"
      );
      assert.ok(
        result.results.some((r: any) => !r.passed && r.name.includes("/markets")),
        "Expected dashboard /markets 404 failure to be recorded"
      );
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it("verifies deployment-smoke-test.mjs passes 100% against healthy backend + compiled frontend/dashboard builds with SPA fallback", async () => {
    const feBuildDir = path.join(REPO_ROOT, "frontend", "build");
    const dbBuildDir = path.join(REPO_ROOT, "dashboard", "build");
    if (!fs.existsSync(path.join(feBuildDir, "index.html")) || !fs.existsSync(path.join(dbBuildDir, "index.html"))) {
      return; // Skip build-dir check if CI runs backend job before frontend/dashboard build exists
    }

    const smokeModuleUrl = pathToFileURL(
      path.join(CI_SCRIPTS_DIR, "deployment-smoke-test.mjs")
    ).href;
    const { runDeploymentSmokeTests } = await import(smokeModuleUrl);

    const serveSpaBuild = (buildDir: string) =>
      http.createServer((req, res) => {
        const cleanPath = (req.url || "/").split("?")[0];
        const candidate = path.join(buildDir, cleanPath === "/" ? "index.html" : cleanPath);
        const resolved = candidate.startsWith(buildDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(buildDir, "index.html");
        const ext = path.extname(resolved).toLowerCase();
        const ct =
          ext === ".html"
            ? "text/html; charset=utf-8"
            : ext === ".js"
            ? "application/javascript; charset=utf-8"
            : ext === ".svg"
            ? "image/svg+xml"
            : "application/octet-stream";
        res.writeHead(200, { "Content-Type": ct });
        res.end(fs.readFileSync(resolved));
      });

    const feServer = serveSpaBuild(feBuildDir);
    const dbServer = serveSpaBuild(dbBuildDir);

    await Promise.all([
      new Promise<void>((r) => feServer.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => dbServer.listen(0, "127.0.0.1", r)),
    ]);

    const feUrl = `http://127.0.0.1:${(feServer.address() as any).port}`;
    const dbUrl = `http://127.0.0.1:${(dbServer.address() as any).port}`;

    try {
      const result = await runDeploymentSmokeTests({
        mode: "production",
        frontendUrl: feUrl,
        dashboardUrl: dbUrl,
      });
      assert.equal(result.failedCount, 0, `Expected 0 SPA smoke failures, got ${result.failedCount}`);
      assert.ok(result.passedCount >= 16, `Expected >=16 frontend+dashboard smoke assertions, got ${result.passedCount}`);
    } finally {
      await Promise.all([
        new Promise<void>((r) => feServer.close(() => r())),
        new Promise<void>((r) => dbServer.close(() => r())),
      ]);
    }
  });
});
