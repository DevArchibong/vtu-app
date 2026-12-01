
import { Router } from "express";
import {
  authenticate,
  type AuthenticatedRequest,
} from "../middleware/authenticate.js";
import { prisma } from "../lib/prisma.js";
import type { DataSupplierProvider } from "../providers/dataSupplierProvider.js";
import {
  DataPurchaseError,
  executeDataPurchase,
} from "../services/dataPurchaseService.js";

export function createDataPurchaseRouter(provider: DataSupplierProvider | null) {
  const router = Router();

  // GET /api/data-purchases
  // Returns the authenticated customer's paginated purchase history.
  router.get(
    "/data-purchases",
    authenticate,
    async (req: AuthenticatedRequest, res) => {
      if (req.user?.role !== "CUSTOMER") {
        res.status(403).json({
          error: "Only customer accounts can access purchase history.",
          code: "CUSTOMER_ACCOUNT_REQUIRED",
        });
        return;
      }

      const pageValue = req.query.page;
      const limitValue = req.query.limit;

      const page = pageValue === undefined ? 1 : Number(pageValue);
      const limit = limitValue === undefined ? 20 : Number(limitValue);

      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 50
      ) {
        res.status(400).json({
          error:
            "Page must be a positive integer and limit must be between 1 and 50.",
          code: "INVALID_PAGINATION",
        });
        return;
      }

      try {
        const userId = req.user.id;
        const skip = (page - 1) * limit;

        const [purchases, total] = await Promise.all([
          prisma.dataPurchase.findMany({
            where: { userId },
            select: {
              id: true,
              reference: true,
              phoneNumber: true,
              amountKobo: true,
              networkCode: true,
              networkName: true,
              bundleName: true,
              dataAmountMb: true,
              validityDays: true,
              dataType: true,
              status: true,
              createdAt: true,
              updatedAt: true,
            },
            orderBy: { createdAt: "desc" },
            skip,
            take: limit,
          }),
          prisma.dataPurchase.count({
            where: { userId },
          }),
        ]);

        res.status(200).json({
          purchases: purchases.map((purchase) => ({
            ...purchase,
            amountNaira: purchase.amountKobo / 100,
          })),
          pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
            hasNextPage: page * limit < total,
            hasPreviousPage: page > 1,
          },
        });
      } catch (error) {
        console.error("Data purchase history error:", error);

        res.status(500).json({
          error: "Unable to retrieve purchase history.",
          code: "PURCHASE_HISTORY_FAILED",
        });
      }
    },
  );

  // GET /api/data-purchases/:purchaseId
  // Returns one purchase belonging to the authenticated customer.
  router.get(
    "/data-purchases/:purchaseId",
    authenticate,
    async (req: AuthenticatedRequest, res) => {
      if (req.user?.role !== "CUSTOMER") {
        res.status(403).json({
          error: "Only customer accounts can access purchase details.",
          code: "CUSTOMER_ACCOUNT_REQUIRED",
        });
        return;
      }

      const purchaseIdParam = req.params.purchaseId;

      if (
        typeof purchaseIdParam !== "string" ||
        !purchaseIdParam.trim()
      ) {
        res.status(400).json({
          error: "A valid purchase ID is required.",
          code: "INVALID_PURCHASE_ID",
        });
        return;
      }

      const purchaseId = purchaseIdParam.trim();

      try {
        const purchase = await prisma.dataPurchase.findFirst({
          where: {
            id: purchaseId,
            userId: req.user.id,
          },
          select: {
            id: true,
            reference: true,
            phoneNumber: true,
            amountKobo: true,
            networkCode: true,
            networkName: true,
            bundleName: true,
            dataAmountMb: true,
            validityDays: true,
            dataType: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        });

        if (!purchase) {
          res.status(404).json({
            error: "Data purchase not found.",
            code: "PURCHASE_NOT_FOUND",
          });
          return;
        }

        res.status(200).json({
          purchase: {
            ...purchase,
            amountNaira: purchase.amountKobo / 100,
          },
        });
      } catch (error) {
        console.error("Data purchase detail error:", error);

        res.status(500).json({
          error: "Unable to retrieve purchase details.",
          code: "PURCHASE_DETAILS_FAILED",
        });
      }
    },
  );

  // POST /api/data-purchases
  // Executes a new data purchase.
  router.post(
    "/data-purchases",
    authenticate,
    async (req: AuthenticatedRequest, res) => {
      if (req.user?.role !== "CUSTOMER") {
        res.status(403).json({
          error: "Only customer accounts can purchase data.",
          code: "CUSTOMER_ACCOUNT_REQUIRED",
        });
        return;
      }

      const body = req.body as {
        dataBundleId?: unknown;
        phoneNumber?: unknown;
      };

      if (
        !body ||
        typeof body.dataBundleId !== "string" ||
        !body.dataBundleId.trim() ||
        typeof body.phoneNumber !== "string" ||
        !body.phoneNumber.trim()
      ) {
        res.status(400).json({
          error: "A data bundle and destination phone number are required.",
          code: "INVALID_PURCHASE_DETAILS",
        });
        return;
      }

      const idempotencyKey = req.get("Idempotency-Key");

      if (!idempotencyKey) {
        res.status(400).json({
          error: "The Idempotency-Key header is required.",
          code: "INVALID_IDEMPOTENCY_KEY",
        });
        return;
      }

      try {
        const result = await executeDataPurchase(
          {
            userId: req.user.id,
            dataBundleId: body.dataBundleId,
            phoneNumber: body.phoneNumber,
            idempotencyKey,
          },
          provider,
        );

        const statusCode = result.status === "SUCCESSFUL" ? 200 : 202;

        res.status(statusCode).json({
          message:
            result.status === "SUCCESSFUL"
              ? "Data purchase completed successfully."
              : result.status === "REFUNDED"
                ? "The purchase failed and your wallet has been refunded."
                : result.status === "REVIEW_REQUIRED"
                  ? "The purchase requires further verification."
                  : "Your data purchase is being processed.",
          purchase: {
            id: result.purchaseId,
            reference: result.reference,
            status: result.status,
            amountKobo: result.amountKobo,
            amountNaira: result.amountKobo / 100,
            duplicate: result.duplicate,
            ...("supplierReference" in result
              ? { supplierReference: result.supplierReference }
              : {}),
            ...("failureCode" in result
              ? { failureCode: result.failureCode }
              : {}),
            ...("balanceAfterKobo" in result
              ? {
                  balanceAfterKobo: result.balanceAfterKobo,
                  balanceAfterNaira: result.balanceAfterKobo / 100,
                }
              : {}),
          },
        });
      } catch (error) {
        if (error instanceof DataPurchaseError) {
          const statusByCode: Record<string, number> = {
            SUPPLIER_NOT_CONFIGURED: 503,
            INVALID_SUPPLIER_PROVIDER: 503,
            NO_AVAILABLE_SUPPLIER: 503,
            SUPPLIER_PROVIDER_MISMATCH: 503,
            INVALID_PURCHASE_DETAILS: 400,
            INVALID_PHONE_NUMBER: 400,
            INVALID_IDEMPOTENCY_KEY: 400,
            INVALID_BUNDLE_PRICE: 500,
            INVALID_SUPPLIER_COST: 500,
            DATA_BUNDLE_UNAVAILABLE: 404,
            WALLET_NOT_FOUND: 404,
            INSUFFICIENT_WALLET_BALANCE: 409,
            PURCHASE_NOT_FOUND: 404,
            REFUND_BALANCE_LIMIT_EXCEEDED: 500,
          };

          res.status(statusByCode[error.code] ?? 400).json({
            error: error.message,
            code: error.code,
          });
          return;
        }

        console.error("Data purchase route error:", error);

        res.status(500).json({
          error: "An unexpected error occurred while processing the purchase.",
          code: "DATA_PURCHASE_FAILED",
        });
      }
    },
  );

  return router;
}
