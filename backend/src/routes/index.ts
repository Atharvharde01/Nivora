import { RequestHandler, Router } from "express";
import { AuthRouterDependencies, createAuthRouter } from "../modules/auth/auth.routes";
import { createAuthMiddleware } from "../modules/auth/auth.middleware";
import { JwtService } from "../modules/auth/jwt.service";
import { InstrumentController } from "../modules/instruments/instrument.controller";
import { createInstrumentRouter } from "../modules/instruments/instrument.routes";
import { WatchlistController } from "../modules/watchlist/watchlist.controller";
import { WatchlistService } from "../modules/watchlist/watchlist.service";
import { createWatchlistRouter } from "../modules/watchlist/watchlist.routes";
import { OrderController } from "../modules/orders/order.controller";
import { createOrderRouter } from "../modules/orders/order.routes";
import { PortfolioController } from "../modules/portfolio/portfolio.controller";
import { createPortfolioRouter } from "../modules/portfolio/portfolio.routes";
import { TradeController } from "../modules/trades/trade.controller";
import { createTradeRouter } from "../modules/trades/trade.routes";
import { AccountController } from "../modules/practice-accounts/account.controller";
import { createAccountRouter } from "../modules/practice-accounts/account.routes";
import { MarketDataController } from "../modules/market-indices/market-data.controller";
import { createMarketDataRouter } from "../modules/market-indices/market-data.routes";
import { UserController } from "../modules/users/user.controller";
import { createUserRouter } from "../modules/users/user.routes";
import {
  apiV1AuthFailureRateLimiter,
  apiV1IpBurstCeilingRateLimiter,
  marketDataReadRateLimiter,
} from "../shared/security";

export interface AppRouterDependencies {
  authDependencies: AuthRouterDependencies;
  jwtService?: JwtService;
  instrumentController?: InstrumentController;
  marketDataController?: MarketDataController;
  watchlistController?: WatchlistController;
  orderController?: OrderController;
  portfolioController?: PortfolioController;
  tradeController?: TradeController;
  accountController?: AccountController;
  userController?: UserController;
}

export function createAppRouter(dependencies: AppRouterDependencies): Router {
  const router = Router();

  // /auth routes
  router.use("/auth", createAuthRouter(dependencies.authDependencies));

  // /api/v1 routes
  const apiV1Router = Router();
  const jwtService =
    dependencies.jwtService ?? dependencies.authDependencies.jwtService;
  if (!jwtService) {
    throw new Error(
      "JwtService must be provided to initialize API router authentication."
    );
  }
  const authMiddleware: RequestHandler = createAuthMiddleware(jwtService);

  const instrumentController =
    dependencies.instrumentController ?? new InstrumentController();
  const marketDataController =
    dependencies.marketDataController ?? new MarketDataController();
  const watchlistController =
    dependencies.watchlistController ??
    new WatchlistController({ watchlistService: new WatchlistService() });
  const orderController =
    dependencies.orderController ?? new OrderController();
  const portfolioController =
    dependencies.portfolioController ?? new PortfolioController();
  const tradeController =
    dependencies.tradeController ?? new TradeController();
  const accountController =
    dependencies.accountController ?? new AccountController();
  const userController = dependencies.userController ?? new UserController();

  // Pre-auth IP safety guards on /api/v1/* (blocks unauthenticated 401/403 floods & extreme IP bursts)
  apiV1Router.use(apiV1IpBurstCeilingRateLimiter);
  apiV1Router.use(apiV1AuthFailureRateLimiter);

  apiV1Router.use(
    "/instruments",
    authMiddleware,
    marketDataReadRateLimiter,
    createInstrumentRouter(instrumentController)
  );
  apiV1Router.use(
    "/market",
    authMiddleware,
    marketDataReadRateLimiter,
    createMarketDataRouter(marketDataController)
  );
  apiV1Router.use(
    "/watchlist",
    createWatchlistRouter(watchlistController, authMiddleware)
  );
  apiV1Router.use(
    "/orders",
    createOrderRouter(orderController, authMiddleware)
  );
  apiV1Router.use(
    "/portfolio",
    createPortfolioRouter(portfolioController, authMiddleware)
  );
  apiV1Router.use(
    "/trades",
    createTradeRouter(tradeController, authMiddleware)
  );
  apiV1Router.use(
    "/accounts",
    createAccountRouter(accountController, authMiddleware)
  );
  apiV1Router.use("/users", createUserRouter(userController, authMiddleware));

  router.use("/api/v1", apiV1Router);

  return router;
}
