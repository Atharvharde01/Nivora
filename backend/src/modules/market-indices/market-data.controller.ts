import { NextFunction, Request, Response } from "express";
import { CandleInterval } from "../market-candles/market-candle.types";
import { parseMarketQueryDate } from "../market-candles/market-candle.utils";
import { ShortLivedTtlCache } from "../../shared/cache/ttl-cache";
import {
  CandleQueryOptions,
  MarketDataService,
  MarketDataServiceError,
} from "./market-data.service";

export const DEFAULT_MARKET_INDICES_CACHE_TTL_MS = 2000;
export const DEFAULT_MARKET_CANDLES_CACHE_TTL_MS = 3000;

export interface MarketDataControllerDependencies {
  readonly marketDataService?: MarketDataService;
  /** Override short-lived shared market read cache TTL (0 disables caching). */
  readonly indicesCacheTtlMs?: number;
  readonly candlesCacheTtlMs?: number;
}

function parseCandleQueryFromRequest(req: Request): CandleQueryOptions {
  const intervalRaw = req.query.interval;
  const interval =
    typeof intervalRaw === "string" && intervalRaw.trim().length > 0
      ? (intervalRaw.trim() as CandleInterval)
      : undefined;

  const fromRaw = req.query.from;
  let from: Date | undefined;
  if (fromRaw instanceof Date) {
    from = fromRaw;
  } else if (typeof fromRaw === "string" && fromRaw.trim().length > 0) {
    from = parseMarketQueryDate(fromRaw, "start") ?? new Date("invalid");
  }

  const toRaw = req.query.to;
  let to: Date | undefined;
  if (toRaw instanceof Date) {
    to = toRaw;
  } else if (typeof toRaw === "string" && toRaw.trim().length > 0) {
    to = parseMarketQueryDate(toRaw, "end") ?? new Date("invalid");
  }

  const limitRaw = req.query.limit;
  const limit =
    typeof limitRaw === "number"
      ? limitRaw
      : typeof limitRaw === "string" && limitRaw.trim().length > 0
      ? Number(limitRaw.trim())
      : undefined;

  return { interval, from, to, limit };
}

export class MarketDataController {
  private readonly marketDataService: MarketDataService;
  private readonly indicesCache: ShortLivedTtlCache<unknown>;
  private readonly candlesCache: ShortLivedTtlCache<unknown>;

  constructor(dependencies: MarketDataControllerDependencies = {}) {
    this.marketDataService =
      dependencies.marketDataService ?? new MarketDataService();
    const isTestEnv = process.env.NODE_ENV === "test";
    const indicesTtl =
      dependencies.indicesCacheTtlMs ??
      (isTestEnv ? 0 : DEFAULT_MARKET_INDICES_CACHE_TTL_MS);
    const candlesTtl =
      dependencies.candlesCacheTtlMs ??
      (isTestEnv ? 0 : DEFAULT_MARKET_CANDLES_CACHE_TTL_MS);
    this.indicesCache = new ShortLivedTtlCache({
      defaultTtlMs: indicesTtl,
      maxEntries: 16,
    });
    this.candlesCache = new ShortLivedTtlCache({
      defaultTtlMs: candlesTtl,
      maxEntries: 250,
    });
  }

  public clearCache(): void {
    this.indicesCache.clear();
    this.candlesCache.clear();
  }

  /**
   * GET /api/v1/market/indices
   * Lists all synthetic market indices ("NIFTY50", "SENSEX").
   */
  public listIndices = async (
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const cacheKey = "indices:all";
      const cached = this.indicesCache.get(cacheKey);
      if (cached !== undefined) {
        res.setHeader("Cache-Control", "private, max-age=2");
        res.status(200).json({
          success: true,
          data: {
            items: cached,
          },
        });
        return;
      }

      const indices = await this.marketDataService.listMarketIndices();
      this.indicesCache.set(cacheKey, indices);

      res.setHeader("Cache-Control", "private, max-age=2");
      res.status(200).json({
        success: true,
        data: {
          items: indices,
        },
      });
    } catch (err: unknown) {
      next(err);
    }
  };

  /**
   * GET /api/v1/market/indices/:symbol
   * Retrieves a single synthetic market index with constituent breakdown.
   */
  public getIndexBySymbol = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { symbol } = req.params;
      const normalizedKey = `index:${(symbol ?? "").trim().toUpperCase()}`;
      const cached = this.indicesCache.get(normalizedKey);
      if (cached !== undefined) {
        res.setHeader("Cache-Control", "private, max-age=2");
        res.status(200).json({
          success: true,
          data: {
            index: cached,
          },
        });
        return;
      }

      const index = await this.marketDataService.getMarketIndexBySymbol(
        symbol ?? ""
      );
      this.indicesCache.set(normalizedKey, index);

      res.setHeader("Cache-Control", "private, max-age=2");
      res.status(200).json({
        success: true,
        data: {
          index,
        },
      });
    } catch (err: unknown) {
      if (err instanceof MarketDataServiceError) {
        res.status(err.statusCode).json({
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
        return;
      }
      next(err);
    }
  };

  /**
   * GET /api/v1/market/indices/:symbol/candles
   * Retrieves historical OHLC candles for a synthetic market index.
   */
  public getIndexCandles = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { symbol } = req.params;
      const queryOptions = parseCandleQueryFromRequest(req);
      const fromKey =
        queryOptions.from && !Number.isNaN(queryOptions.from.getTime())
          ? queryOptions.from.toISOString()
          : "";
      const toKey =
        queryOptions.to && !Number.isNaN(queryOptions.to.getTime())
          ? queryOptions.to.toISOString()
          : "";
      const cacheKey = `idx-candles:${(symbol ?? "").trim().toUpperCase()}|${queryOptions.interval ?? ""}|${fromKey}|${toKey}|${queryOptions.limit ?? ""}`;
      const cached = this.candlesCache.get(cacheKey);
      if (cached !== undefined) {
        res.setHeader("Cache-Control", "private, max-age=3");
        res.status(200).json({
          success: true,
          data: cached,
        });
        return;
      }

      const result = await this.marketDataService.getMarketIndexCandles(
        symbol ?? "",
        queryOptions
      );
      this.candlesCache.set(cacheKey, result);

      res.setHeader("Cache-Control", "private, max-age=3");
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err: unknown) {
      if (err instanceof MarketDataServiceError) {
        res.status(err.statusCode).json({
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
        return;
      }
      next(err);
    }
  };

  /**
   * GET /api/v1/market/instruments/:instrumentId/candles
   * Retrieves historical OHLC candles for a tradable equity instrument.
   */
  public getInstrumentCandles = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { instrumentId } = req.params;
      const queryOptions = parseCandleQueryFromRequest(req);
      const fromKey =
        queryOptions.from && !Number.isNaN(queryOptions.from.getTime())
          ? queryOptions.from.toISOString()
          : "";
      const toKey =
        queryOptions.to && !Number.isNaN(queryOptions.to.getTime())
          ? queryOptions.to.toISOString()
          : "";
      const cacheKey = `eq-candles:${(instrumentId ?? "").trim()}|${queryOptions.interval ?? ""}|${fromKey}|${toKey}|${queryOptions.limit ?? ""}`;
      const cached = this.candlesCache.get(cacheKey);
      if (cached !== undefined) {
        res.setHeader("Cache-Control", "private, max-age=3");
        res.status(200).json({
          success: true,
          data: cached,
        });
        return;
      }

      const result = await this.marketDataService.getInstrumentCandles(
        instrumentId ?? "",
        queryOptions
      );
      this.candlesCache.set(cacheKey, result);

      res.setHeader("Cache-Control", "private, max-age=3");
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err: unknown) {
      if (err instanceof MarketDataServiceError) {
        res.status(err.statusCode).json({
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
        return;
      }
      next(err);
    }
  };
}
