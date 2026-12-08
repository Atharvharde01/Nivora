import { Request, Response, NextFunction } from "express";
import { FilterQuery, Types } from "mongoose";
import { parsePaginationParams } from "../../shared/validation/validation.middleware";
import { InstrumentModel } from "./instrument.model";
import { InstrumentQuoteService } from "./instrument-quote.service";
import { InstrumentQuoteError } from "./instrument-quote.types";
import { IInstrument, INSTRUMENT_EXCHANGES, InstrumentExchange } from "./instrument.types";
import { ShortLivedTtlCache } from "../../shared/cache/ttl-cache";

export const DEFAULT_INSTRUMENT_QUOTE_CACHE_TTL_MS = 2000;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface InstrumentControllerDependencies {
  quoteService?: InstrumentQuoteService;
  /** Override short-lived shared read-only quote cache TTL (0 disables caching). */
  quoteCacheTtlMs?: number;
}

export class InstrumentController {
  private readonly quoteService: InstrumentQuoteService;
  private readonly quoteCache: ShortLivedTtlCache<unknown>;
  private readonly listCache: ShortLivedTtlCache<{
    items: unknown[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }>;

  constructor(dependencies: InstrumentControllerDependencies = {}) {
    this.quoteService =
      dependencies.quoteService ?? new InstrumentQuoteService();
    const isTestEnv = process.env.NODE_ENV === "test";
    const quoteTtl =
      dependencies.quoteCacheTtlMs ??
      (isTestEnv ? 0 : DEFAULT_INSTRUMENT_QUOTE_CACHE_TTL_MS);
    this.quoteCache = new ShortLivedTtlCache({
      defaultTtlMs: quoteTtl,
      maxEntries: 200,
    });
    this.listCache = new ShortLivedTtlCache({
      defaultTtlMs: quoteTtl,
      maxEntries: 64,
    });
  }

  public clearCache(): void {
    this.quoteCache.clear();
    this.listCache.clear();
  }

  /**
   * GET /api/v1/instruments
   * Search and filter instruments with deterministic pagination.
   */
  public searchInstruments = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const searchRaw = req.query.search ?? req.query.q;
      const search =
        typeof searchRaw === "string" ? searchRaw.trim() : undefined;

      const exchangeRaw = req.query.exchange;
      const exchange =
        typeof exchangeRaw === "string"
          ? (exchangeRaw.trim().toUpperCase() as InstrumentExchange)
          : undefined;

      const isTradableRaw = req.query.isTradable;

      const { page, limit, skip } = parsePaginationParams(
        req.query.page,
        req.query.limit
      );

      const filter: FilterQuery<IInstrument> = {};

      if (search && search.length > 0) {
        const escaped = escapeRegex(search);
        const regex = new RegExp(escaped, "i");
        filter.$or = [{ symbol: regex }, { name: regex }];
      }

      if (exchange && (INSTRUMENT_EXCHANGES as readonly string[]).includes(exchange)) {
        filter.exchange = exchange;
      }

      if (isTradableRaw !== undefined) {
        const normalizedTradable = String(isTradableRaw).trim().toLowerCase();
        filter.isTradable =
          normalizedTradable === "true" || normalizedTradable === "1";
      }

      const normalizedTradableKey =
        isTradableRaw !== undefined
          ? String(isTradableRaw).trim().toLowerCase() === "true" ||
            String(isTradableRaw).trim().toLowerCase() === "1"
            ? "1"
            : "0"
          : "";
      const isCacheableSearch = !search || search.length <= 32;
      const listCacheKey = isCacheableSearch
        ? `list:${(search ?? "").toUpperCase()}|${exchange ?? ""}|${normalizedTradableKey}|${page}|${limit}`
        : null;

      if (listCacheKey) {
        const cachedListing = this.listCache.get(listCacheKey);
        if (cachedListing !== undefined) {
          res.setHeader("Cache-Control", "private, max-age=2");
          res.status(200).json({
            success: true,
            data: cachedListing,
          });
          return;
        }
      }

      const [items, total] = await Promise.all([
        InstrumentModel.find(filter)
          .sort({ symbol: 1, _id: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        InstrumentModel.countDocuments(filter),
      ]);

      const totalPages = Math.ceil(total / limit) || 1;
      const responseData = {
        items,
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
      };

      if (listCacheKey) {
        this.listCache.set(listCacheKey, responseData);
      }

      res.setHeader("Cache-Control", "private, max-age=2");
      res.status(200).json({
        success: true,
        data: responseData,
      });
    } catch (err: unknown) {
      next(err);
    }
  };

  /**
   * GET /api/v1/instruments/:instrumentId
   * Retrieves instrument details by ObjectId.
   */
  public getInstrumentById = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { instrumentId } = req.params;

      if (
        !instrumentId ||
        !Types.ObjectId.isValid(instrumentId) ||
        new Types.ObjectId(instrumentId).toString() !== instrumentId.trim()
      ) {
        res.status(400).json({
          success: false,
          error: {
            code: "INVALID_INSTRUMENT_ID",
            message: "instrumentId must be a valid MongoDB ObjectId.",
          },
        });
        return;
      }

      const instrument = await InstrumentModel.findById(
        new Types.ObjectId(instrumentId.trim())
      ).lean();

      if (!instrument) {
        res.status(404).json({
          success: false,
          error: {
            code: "INSTRUMENT_NOT_FOUND",
            message: `Instrument ${instrumentId} was not found.`,
          },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: { instrument },
      });
    } catch (err: unknown) {
      next(err);
    }
  };

  /**
   * GET /api/v1/instruments/:instrumentId/quote
   * Retrieves quote snapshot for instrument.
   */
  public getInstrumentQuote = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { instrumentId } = req.params;

      if (
        !instrumentId ||
        !Types.ObjectId.isValid(instrumentId) ||
        new Types.ObjectId(instrumentId).toString() !== instrumentId.trim()
      ) {
        res.status(400).json({
          success: false,
          error: {
            code: "INVALID_INSTRUMENT_ID",
            message: "instrumentId must be a valid MongoDB ObjectId.",
          },
        });
        return;
      }

      const normalizedId = instrumentId.trim();
      const cachedQuote = this.quoteCache.get(normalizedId);
      if (cachedQuote !== undefined) {
        res.setHeader("Cache-Control", "private, max-age=2");
        res.status(200).json({
          success: true,
          data: { quote: cachedQuote },
        });
        return;
      }

      const quote = await this.quoteService.getQuoteByInstrumentId(
        new Types.ObjectId(normalizedId),
        { requireFresh: false, requireTradable: false }
      );
      this.quoteCache.set(normalizedId, quote);

      res.setHeader("Cache-Control", "private, max-age=2");
      res.status(200).json({
        success: true,
        data: { quote },
      });
    } catch (err: unknown) {
      if (err instanceof InstrumentQuoteError) {
        const statusCode = err.code === "INSTRUMENT_NOT_FOUND" ? 404 : 400;
        res.status(statusCode).json({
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
