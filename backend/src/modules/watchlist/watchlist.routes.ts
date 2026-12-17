import { Router, RequestHandler } from "express";
import { WatchlistController } from "./watchlist.controller";
import { validateRequest } from "../../shared/validation/validation.middleware";
import {
  addWatchlistItemBodySchema,
  instrumentIdParamsSchema,
  reorderWatchlistBodySchema,
} from "../../shared/validation/schemas";
import {
  authenticatedReadRateLimiter,
  watchlistMutationRateLimiter,
} from "../../shared/security";

export function createWatchlistRouter(
  controller: WatchlistController,
  authMiddleware: RequestHandler
): Router {
  const router = Router();

  router.use(authMiddleware);

  router.get("/", authenticatedReadRateLimiter, controller.getWatchlist);
  router.post(
    "/items",
    watchlistMutationRateLimiter,
    validateRequest({ body: addWatchlistItemBodySchema }),
    controller.addItem
  );
  router.delete(
    "/items/:instrumentId",
    watchlistMutationRateLimiter,
    validateRequest({ params: instrumentIdParamsSchema }),
    controller.removeItem
  );
  router.patch(
    "/reorder",
    watchlistMutationRateLimiter,
    validateRequest({ body: reorderWatchlistBodySchema }),
    controller.reorderWatchlist
  );

  return router;
}
