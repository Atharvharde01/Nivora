import "dotenv/config";
import mongoose from "mongoose";
import { createApp } from "./src/app";
import {
  connectDatabase,
  DatabaseConnectionError,
  getMongoRuntimeDiagnostics,
  parseMongoConnectionDiagnostics,
} from "./src/config/database";
import { loadEnvConfig, EnvConfig } from "./src/config/env";
import { BrevoEmailService } from "./src/modules/auth/email.service";
import { OtpService } from "./src/modules/auth/otp.service";
import { JwtService } from "./src/modules/auth/jwt.service";
import { AuthService } from "./src/modules/auth/auth.service";
import { AuthController } from "./src/modules/auth/auth.controller";
import { InstrumentQuoteService } from "./src/modules/instruments/instrument-quote.service";
import { InstrumentController } from "./src/modules/instruments/instrument.controller";
import { WatchlistService } from "./src/modules/watchlist/watchlist.service";
import { WatchlistController } from "./src/modules/watchlist/watchlist.controller";
import { PracticeAccountService } from "./src/modules/practice-accounts/account.service";
import { OrderExecutionService } from "./src/modules/orders/order-execution.service";
import { OrderController } from "./src/modules/orders/order.controller";
import { PortfolioService } from "./src/modules/portfolio/portfolio.service";
import { PortfolioController } from "./src/modules/portfolio/portfolio.controller";
import { TradeController } from "./src/modules/trades/trade.controller";
import { AccountController } from "./src/modules/practice-accounts/account.controller";
import { MarketSimulationEngine } from "./src/modules/market-simulation/market-simulation.engine";
import { MarketSimulationService } from "./src/modules/market-simulation/market-simulation.service";
import { MarketSimulationScheduler } from "./src/modules/market-simulation/market-simulation.scheduler";
import { createAppRouter } from "./src/routes";

// ==========================================
// 1. ENVIRONMENT & CONFIGURATION VALIDATION
// ==========================================
let config: EnvConfig;
try {
  config = loadEnvConfig();
} catch (err: unknown) {
  const message =
    err instanceof Error
      ? err.message
      : "Environment configuration validation failed.";
  console.error(`FATAL: ${message}`);
  process.exit(1);
}

const emailService = new BrevoEmailService({
  apiKey: config.brevoApiKey,
  senderEmail: config.brevoSenderEmail,
  senderName: config.brevoSenderName,
});

const otpService = new OtpService({
  hmacSecret: config.otpSecret,
  emailService,
});

const jwtService = new JwtService({
  accessSecret: config.jwtAccessSecret,
  issuer: config.jwtIssuer,
  audience: config.jwtAudience,
});

const authService = new AuthService({
  otpService,
  jwtService,
});

const authController = new AuthController({
  otpService,
  authService,
  jwtService,
  cookieConfig: {
    isProduction: config.isProduction,
    sameSite: config.cookieSameSite,
    secure: config.cookieSecure,
  },
  allowedOrigins: config.allowedOrigins,
  csrfSecret: config.csrfSecret,
});

const instrumentQuoteService = new InstrumentQuoteService();
const instrumentController = new InstrumentController({
  quoteService: instrumentQuoteService,
});

const watchlistService = new WatchlistService({
  quoteService: instrumentQuoteService,
});
const watchlistController = new WatchlistController({
  watchlistService,
});

const practiceAccountService = new PracticeAccountService();
const orderExecutionService = new OrderExecutionService({
  quoteService: instrumentQuoteService,
});
const orderController = new OrderController({
  orderExecutionService,
  practiceAccountService,
});

const portfolioService = new PortfolioService({
  quoteService: instrumentQuoteService,
  accountService: practiceAccountService,
});
const portfolioController = new PortfolioController({
  portfolioService,
});
const tradeController = new TradeController();
const accountController = new AccountController({
  practiceAccountService,
});

const marketSimulationEngine = new MarketSimulationEngine({
  config: {
    maxMoveBps: config.marketSimulationMaxMoveBps ?? 75,
  },
});
const marketSimulationService = new MarketSimulationService({
  engine: marketSimulationEngine,
});
const marketSimulationScheduler = new MarketSimulationScheduler({
  service: marketSimulationService,
  enabled: config.marketSimulationEnabled ?? false,
  intervalMs: config.marketSimulationIntervalMs ?? 5_000,
  onTickError: (err) => {
    const msg = err instanceof Error ? err.message : "Unknown tick error";
    console.error(`[MarketSimulation] Tick execution error: ${msg}`);
  },
});

const appRouter = createAppRouter({
  authDependencies: { authController, jwtService },
  instrumentController,
  watchlistController,
  orderController,
  portfolioController,
  tradeController,
  accountController,
});

const app = createApp({
  isProduction: config.isProduction,
  allowedOrigins: config.allowedOrigins,
  router: appRouter,
  trustProxy: config.trustProxy,
});

// ==========================================
// 2. ASYNC STARTUP & GRACEFUL SHUTDOWN
// ==========================================
let server: ReturnType<typeof app.listen> | null = null;
let isShuttingDown = false;

async function startServer(): Promise<void> {
  try {
    const preDiag = parseMongoConnectionDiagnostics(config.mongoUrl);
    console.log(
      `Connecting to MongoDB [host=${preDiag.host}, configuredDb=${preDiag.configuredDatabaseName ?? "none"}]...`
    );
    const connected = await connectDatabase(config.mongoUrl, config.isProduction);
    const postDiag = getMongoRuntimeDiagnostics(config.mongoUrl, connected.connection);
    console.log(
      `MongoDB connection established [host=${postDiag.host}, configuredDb=${postDiag.configuredDatabaseName ?? "none"}, connectedDb=${postDiag.connectedDatabaseName ?? "unknown"}, ready=${postDiag.ready}, readyState=${postDiag.readyState}].`
    );

    const HOST = "0.0.0.0";
    server = app.listen(config.port, HOST, () => {
      console.log(
        `Server listening on http://${HOST}:${config.port} [${config.nodeEnv}]`
      );
      if (marketSimulationScheduler.start()) {
        console.log(
          `Market simulation scheduler started [interval=${
            config.marketSimulationIntervalMs ?? 5_000
          }ms, maxMoveBps=${config.marketSimulationMaxMoveBps ?? 75}].`
        );
      } else {
        console.log("Market simulation scheduler is disabled.");
      }
    });
  } catch (err: unknown) {
    const category =
      err instanceof DatabaseConnectionError ? err.category : "UNKNOWN";
    console.error(`FATAL: MongoDB connection failed. Category: ${category}.`);
    process.exit(1);
  }
}

async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    console.log(`Shutdown already in progress, ignoring duplicate ${signal}`);
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}. Starting graceful shutdown...`);

  try {
    await marketSimulationScheduler.stop();
    console.log("Market simulation scheduler stopped cleanly.");
  } catch {
    console.error("Error stopping market simulation scheduler during shutdown.");
  }

  if (server) {
    server.close(async (err) => {
      if (err) {
        console.error("Error closing HTTP server during shutdown.");
      } else {
        console.log("HTTP server closed.");
      }

      try {
        await mongoose.disconnect();
        console.log("MongoDB disconnected cleanly.");
        process.exit(0);
      } catch {
        console.error("Error disconnecting MongoDB during shutdown.");
        process.exit(1);
      }
    });

    // Force close if existing requests hang beyond 10s
    setTimeout(() => {
      console.error("Forced shutdown: requests did not terminate within timeout.");
      process.exit(1);
    }, 10000).unref();
  } else {
    try {
      await mongoose.disconnect();
      process.exit(0);
    } catch {
      console.error("Error disconnecting MongoDB during shutdown.");
      process.exit(1);
    }
  }
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("message", (msg) => {
  if (msg === "shutdown" || msg === "SIGTERM" || msg === "SIGINT") {
    gracefulShutdown(String(msg));
  }
});

// Start server
startServer();
