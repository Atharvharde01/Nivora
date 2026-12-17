import { Router, RequestHandler } from "express";
import { AccountController } from "./account.controller";
import { validateRequest } from "../../shared/validation/validation.middleware";
import {
  accountIdParamsSchema,
  idempotencyKeyHeaderObjectSchema,
  listLedgerQuerySchema,
  paginationQuerySchema,
  resetAccountBodySchema,
} from "../../shared/validation/schemas";
import {
  accountResetRateLimiter,
  authenticatedReadRateLimiter,
} from "../../shared/security";

export function createAccountRouter(
  controller: AccountController,
  authMiddleware: RequestHandler
): Router {
  const router = Router();

  router.use(authMiddleware);

  router.get("/active", authenticatedReadRateLimiter, controller.getActiveAccount);
  router.get(
    "/",
    authenticatedReadRateLimiter,
    validateRequest({ query: paginationQuerySchema }),
    controller.listAccounts
  );
  router.get(
    "/:accountId",
    authenticatedReadRateLimiter,
    validateRequest({ params: accountIdParamsSchema }),
    controller.getAccountById
  );
  router.get(
    "/:accountId/balance",
    authenticatedReadRateLimiter,
    validateRequest({ params: accountIdParamsSchema }),
    controller.getAccountBalance
  );
  router.get(
    "/:accountId/ledger",
    authenticatedReadRateLimiter,
    validateRequest({
      params: accountIdParamsSchema,
      query: listLedgerQuerySchema,
    }),
    controller.getAccountLedger
  );
  router.post(
    "/reset",
    accountResetRateLimiter,
    validateRequest({
      headers: idempotencyKeyHeaderObjectSchema,
      body: resetAccountBodySchema,
    }),
    controller.resetAccount
  );

  return router;
}
