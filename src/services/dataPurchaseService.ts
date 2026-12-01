
import { randomUUID } from "node:crypto";

import { prisma } from "../lib/prisma.js";
import type {
  DataSupplierProvider,
  DataSupplierPurchaseResult,
} from "../providers/dataSupplierProvider.js";
import { normalizePhoneNumber } from "./phoneNumberService.js";

const MAX_DATABASE_INTEGER = 2_147_483_647;

export class DataPurchaseError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "DataPurchaseError";
  }
}

export type ReserveDataPurchaseResult =
  | {
      status: "PROCESSING";
      duplicate: false;
      purchaseId: string;
      reference: string;
      amountKobo: number;
      balanceAfterKobo: number;
    }
  | {
      status: string;
      duplicate: true;
      purchaseId: string;
      reference: string;
      amountKobo: number;
    };

export interface ReserveDataPurchaseInput {
  userId: string;
  dataBundleId: string;
  phoneNumber: string;
  idempotencyKey: string;
}

export type ExecuteDataPurchaseResult =
  | ReserveDataPurchaseResult
  | {
      status: "SUCCESSFUL";
      duplicate: false;
      purchaseId: string;
      reference: string;
      supplierReference: string;
      amountKobo: number;
    }
  | {
      status: "REFUNDED";
      duplicate: false;
      purchaseId: string;
      reference: string;
      amountKobo: number;
      failureCode: string;
    }
  | {
      status: "REVIEW_REQUIRED";
      duplicate: false;
      purchaseId: string;
      reference: string;
      amountKobo: number;
      failureCode: string;
    };

type TransactionClient = Parameters<
  Parameters<typeof prisma.$transaction>[0]
>[0];

/**
 * Acquire a PostgreSQL transaction-level advisory lock.
 */
async function acquirePurchaseLock(
  tx: TransactionClient,
  lockKey: string,
): Promise<void> {
  await tx.$queryRaw`
    WITH acquired_lock AS (
      SELECT pg_advisory_xact_lock(
        hashtext(${lockKey})::bigint
      )
    )
    SELECT 1::integer AS locked
  `;
}

/**
 * Reserve a purchase and debit the customer's wallet.
 *
 * This function does not contact the supplier.
 */
export async function reserveDataPurchase(
  input: ReserveDataPurchaseInput,
  provider: DataSupplierProvider | null,
): Promise<ReserveDataPurchaseResult> {
  if (!provider) {
    throw new DataPurchaseError(
      "Data purchase service is currently unavailable.",
      "SUPPLIER_NOT_CONFIGURED",
    );
  }

  if (
    typeof provider.providerCode !== "string" ||
    !provider.providerCode ||
    provider.providerCode.trim() !== provider.providerCode
  ) {
    throw new DataPurchaseError(
      "Invalid supplier provider configuration.",
      "INVALID_SUPPLIER_PROVIDER",
    );
  }

  if (!input.userId || !input.dataBundleId) {
    throw new DataPurchaseError(
      "Customer and data bundle are required.",
      "INVALID_PURCHASE_DETAILS",
    );
  }

  const phoneNumber = normalizePhoneNumber(input.phoneNumber);

  if (!phoneNumber) {
    throw new DataPurchaseError(
      "Enter a valid Nigerian mobile phone number.",
      "INVALID_PHONE_NUMBER",
    );
  }

  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.trim() !== input.idempotencyKey ||
    input.idempotencyKey.length < 8 ||
    input.idempotencyKey.length > 128
  ) {
    throw new DataPurchaseError(
      "A valid idempotency key is required.",
      "INVALID_IDEMPOTENCY_KEY",
    );
  }

  return prisma.$transaction(async (tx) => {
    await acquirePurchaseLock(
      tx,
      `data-purchase-idempotency:${input.userId}:${input.idempotencyKey}`,
    );

    const existingPurchase = await tx.dataPurchase.findUnique({
      where: {
        userId_idempotencyKey: {
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: {
        id: true,
        reference: true,
        amountKobo: true,
        status: true,
      },
    });

    if (existingPurchase) {
      return {
        status: existingPurchase.status,
        duplicate: true,
        purchaseId: existingPurchase.id,
        reference: existingPurchase.reference,
        amountKobo: existingPurchase.amountKobo,
      };
    }

    const walletRecord = await tx.wallet.findUnique({
      where: {
        userId: input.userId,
      },
      select: {
        id: true,
      },
    });

    if (!walletRecord) {
      throw new DataPurchaseError(
        "Customer wallet was not found.",
        "WALLET_NOT_FOUND",
      );
    }

    await acquirePurchaseLock(
      tx,
      `wallet-balance:${walletRecord.id}`,
    );

    const wallet = await tx.wallet.findUnique({
      where: {
        id: walletRecord.id,
      },
      select: {
        id: true,
        balanceKobo: true,
      },
    });

    if (!wallet) {
      throw new DataPurchaseError(
        "Customer wallet was not found.",
        "WALLET_NOT_FOUND",
      );
    }

    const bundle = await tx.dataBundle.findFirst({
      where: {
        id: input.dataBundleId,
        isActive: true,
        network: {
          isActive: true,
        },
      },
      select: {
        id: true,
        name: true,
        dataAmountMb: true,
        validityDays: true,
        sellingPriceKobo: true,
        dataType: true,
        network: {
          select: {
            code: true,
            name: true,
          },
        },
      },
    });

    if (!bundle) {
      throw new DataPurchaseError(
        "This data bundle is unavailable.",
        "DATA_BUNDLE_UNAVAILABLE",
      );
    }

    if (
      !Number.isSafeInteger(bundle.sellingPriceKobo) ||
      bundle.sellingPriceKobo <= 0 ||
      bundle.sellingPriceKobo > MAX_DATABASE_INTEGER
    ) {
      throw new DataPurchaseError(
        "The data bundle has an invalid selling price.",
        "INVALID_BUNDLE_PRICE",
      );
    }

    const supplierProduct = await tx.supplierProduct.findFirst({
      where: {
        dataBundleId: bundle.id,
        isAvailable: true,
        supplier: {
          isActive: true,
        },
      },
      select: {
        id: true,
        supplierProductId: true,
        costPriceKobo: true,
        supplier: {
          select: {
            code: true,
            name: true,
          },
        },
      },
      orderBy: [
        {
          costPriceKobo: "asc",
        },
        {
          supplier: {
            code: "asc",
          },
        },
      ],
    });

    if (!supplierProduct) {
      throw new DataPurchaseError(
        "No active supplier is available for this data bundle.",
        "NO_AVAILABLE_SUPPLIER",
      );
    }

    if (supplierProduct.supplier.code !== provider.providerCode) {
      throw new DataPurchaseError(
        "The configured supplier does not match the selected supplier.",
        "SUPPLIER_PROVIDER_MISMATCH",
      );
    }

    if (
      !Number.isSafeInteger(supplierProduct.costPriceKobo) ||
      supplierProduct.costPriceKobo < 0 ||
      supplierProduct.costPriceKobo > MAX_DATABASE_INTEGER
    ) {
      throw new DataPurchaseError(
        "The supplier has an invalid product cost.",
        "INVALID_SUPPLIER_COST",
      );
    }

    const amountKobo = bundle.sellingPriceKobo;
    const balanceBeforeKobo = wallet.balanceKobo;
    const balanceAfterKobo = balanceBeforeKobo - amountKobo;

    if (balanceAfterKobo < 0) {
      throw new DataPurchaseError(
        "Insufficient wallet balance.",
        "INSUFFICIENT_WALLET_BALANCE",
      );
    }

    const reference = `DATA-${randomUUID()}`;

    const purchase = await tx.dataPurchase.create({
      data: {
        userId: input.userId,
        walletId: wallet.id,
        dataBundleId: bundle.id,
        supplierProductId: supplierProduct.id,
        reference,
        idempotencyKey: input.idempotencyKey,
        phoneNumber,
        amountKobo,
        supplierCostKobo: supplierProduct.costPriceKobo,
        networkCode: bundle.network.code,
        networkName: bundle.network.name,
        bundleName: bundle.name,
        dataAmountMb: bundle.dataAmountMb,
        validityDays: bundle.validityDays,
        dataType: bundle.dataType,
        supplierCode: supplierProduct.supplier.code,
        status: "PROCESSING",
      },
    });

    await tx.wallet.update({
      where: {
        id: wallet.id,
      },
      data: {
        balanceKobo: balanceAfterKobo,
      },
    });

    await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        dataPurchaseId: purchase.id,
        reference: `DATA-DEBIT-${randomUUID()}`,
        type: "DEBIT",
        amountKobo,
        balanceBeforeKobo,
        balanceAfterKobo,
        description: `Data purchase: ${bundle.name}`,
      },
    });

    return {
      status: "PROCESSING",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo,
      balanceAfterKobo,
    };
  });
}

/**
 * Save an uncertain supplier outcome.
 *
 * An uncertain purchase must not be refunded automatically.
 */
async function markPurchaseForReview(
  purchaseId: string,
  failureCode: string,
  failureMessage: string,
): Promise<void> {
  await prisma.dataPurchase.updateMany({
    where: {
      id: purchaseId,
      status: "PROCESSING",
    },
    data: {
      status: "REVIEW_REQUIRED",
      failureCode,
      failureMessage,
    },
  });
}

/**
 * Mark a purchase successful after confirmed supplier delivery.
 */
async function markPurchaseSuccessful(
  purchaseId: string,
  supplierReference: string,
): Promise<void> {
  await prisma.dataPurchase.updateMany({
    where: {
      id: purchaseId,
      status: "PROCESSING",
    },
    data: {
      status: "SUCCESSFUL",
      supplierReference,
      failureCode: null,
      failureMessage: null,
    },
  });
}

/**
 * Refund a definitively failed purchase.
 *
 * The refund, ledger entry and purchase status change happen
 * inside one database transaction.
 */
async function refundFailedPurchase(
  purchaseId: string,
  failureCode: string,
  failureMessage: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await acquirePurchaseLock(
      tx,
      `data-purchase-finalization:${purchaseId}`,
    );

    const purchase = await tx.dataPurchase.findUnique({
      where: {
        id: purchaseId,
      },
      select: {
        id: true,
        walletId: true,
        amountKobo: true,
        bundleName: true,
        status: true,
      },
    });

    if (!purchase) {
      throw new DataPurchaseError(
        "Purchase record was not found.",
        "PURCHASE_NOT_FOUND",
      );
    }

    // A purchase must only be refunded once.
    if (purchase.status !== "PROCESSING") {
      return;
    }

    const existingCredit = await tx.walletTransaction.findFirst({
      where: {
        dataPurchaseId: purchase.id,
        type: "CREDIT",
      },
      select: {
        id: true,
      },
    });

    // Protect against an already-existing refund ledger entry.
    if (existingCredit) {
      await tx.dataPurchase.update({
        where: {
          id: purchase.id,
        },
        data: {
          status: "REFUNDED",
          failureCode,
          failureMessage,
        },
      });

      return;
    }

    await acquirePurchaseLock(
      tx,
      `wallet-balance:${purchase.walletId}`,
    );

    const wallet = await tx.wallet.findUnique({
      where: {
        id: purchase.walletId,
      },
      select: {
        id: true,
        balanceKobo: true,
      },
    });

    if (!wallet) {
      throw new DataPurchaseError(
        "Customer wallet was not found during refund.",
        "WALLET_NOT_FOUND",
      );
    }

    const balanceBeforeKobo = wallet.balanceKobo;
    const balanceAfterKobo =
      balanceBeforeKobo + purchase.amountKobo;

    if (
      !Number.isSafeInteger(balanceAfterKobo) ||
      balanceAfterKobo > MAX_DATABASE_INTEGER
    ) {
      throw new DataPurchaseError(
        "Refund would exceed the wallet balance limit.",
        "REFUND_BALANCE_LIMIT_EXCEEDED",
      );
    }

    await tx.wallet.update({
      where: {
        id: wallet.id,
      },
      data: {
        balanceKobo: balanceAfterKobo,
      },
    });

    await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        dataPurchaseId: purchase.id,
        reference: `DATA-REFUND-${randomUUID()}`,
        type: "CREDIT",
        amountKobo: purchase.amountKobo,
        balanceBeforeKobo,
        balanceAfterKobo,
        description: `Refund for failed data purchase: ${purchase.bundleName}`,
      },
    });

    await tx.dataPurchase.update({
      where: {
        id: purchase.id,
      },
      data: {
        status: "REFUNDED",
        failureCode,
        failureMessage,
      },
    });
  });
}

/**
 * Execute a data purchase from reservation through supplier response.
 *
 * The supplier request is deliberately made outside the database
 * transaction so a slow supplier does not hold wallet database locks.
 */
export async function executeDataPurchase(
  input: ReserveDataPurchaseInput,
  provider: DataSupplierProvider | null,
): Promise<ExecuteDataPurchaseResult> {
  const reservation = await reserveDataPurchase(input, provider);

  // A duplicate request must never submit the supplier purchase again.
  if (reservation.duplicate) {
    return reservation;
  }

  if (!provider) {
    throw new DataPurchaseError(
      "Data purchase service is currently unavailable.",
      "SUPPLIER_NOT_CONFIGURED",
    );
  }

  const purchase = await prisma.dataPurchase.findUnique({
    where: {
      id: reservation.purchaseId,
    },
    select: {
      id: true,
      reference: true,
      phoneNumber: true,
      amountKobo: true,
      status: true,
      supplierProduct: {
        select: {
          supplierProductId: true,
        },
      },
    },
  });

  if (!purchase) {
    throw new DataPurchaseError(
      "Purchase record could not be loaded.",
      "PURCHASE_NOT_FOUND",
    );
  }

  if (purchase.status !== "PROCESSING") {
    return {
      status: purchase.status,
      duplicate: true,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
    };
  }

  if (
    !purchase.supplierProduct.supplierProductId ||
    !purchase.supplierProduct.supplierProductId.trim()
  ) {
    await markPurchaseForReview(
      purchase.id,
      "INVALID_SUPPLIER_PRODUCT_CODE",
      "The supplier product code is missing.",
    );

    return {
      status: "REVIEW_REQUIRED",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
      failureCode: "INVALID_SUPPLIER_PRODUCT_CODE",
    };
  }

  let supplierResult: DataSupplierPurchaseResult;

  try {
    supplierResult = await provider.purchaseData({
      internalReference: purchase.reference,
      phoneNumber: purchase.phoneNumber,
      supplierProductCode:
        purchase.supplierProduct.supplierProductId,
    });
  } catch {
    // A network error does not prove that the supplier failed.
    await markPurchaseForReview(
      purchase.id,
      "SUPPLIER_RESPONSE_UNKNOWN",
      "The supplier response could not be confirmed. Manual reconciliation is required.",
    );

    return {
      status: "REVIEW_REQUIRED",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
      failureCode: "SUPPLIER_RESPONSE_UNKNOWN",
    };
  }

  if (
    !supplierResult ||
    typeof supplierResult !== "object"
  ) {
    await markPurchaseForReview(
      purchase.id,
      "INVALID_SUPPLIER_RESPONSE",
      "The supplier returned an invalid response.",
    );

    return {
      status: "REVIEW_REQUIRED",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
      failureCode: "INVALID_SUPPLIER_RESPONSE",
    };
  }

  if (supplierResult.outcome === "SUCCESS") {
    if (
      typeof supplierResult.supplierReference !== "string" ||
      !supplierResult.supplierReference.trim()
    ) {
      await markPurchaseForReview(
        purchase.id,
        "INVALID_SUPPLIER_REFERENCE",
        "The supplier confirmed success but did not provide a valid transaction reference.",
      );

      return {
        status: "REVIEW_REQUIRED",
        duplicate: false,
        purchaseId: purchase.id,
        reference: purchase.reference,
        amountKobo: purchase.amountKobo,
        failureCode: "INVALID_SUPPLIER_REFERENCE",
      };
    }

    await markPurchaseSuccessful(
      purchase.id,
      supplierResult.supplierReference,
    );

    return {
      status: "SUCCESSFUL",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      supplierReference: supplierResult.supplierReference,
      amountKobo: purchase.amountKobo,
    };
  }

  if (supplierResult.outcome === "FAILED") {
    if (
      typeof supplierResult.failureCode !== "string" ||
      !supplierResult.failureCode.trim() ||
      typeof supplierResult.failureMessage !== "string" ||
      !supplierResult.failureMessage.trim()
    ) {
      await markPurchaseForReview(
        purchase.id,
        "INVALID_SUPPLIER_FAILURE_RESPONSE",
        "The supplier failure response was incomplete.",
      );

      return {
        status: "REVIEW_REQUIRED",
        duplicate: false,
        purchaseId: purchase.id,
        reference: purchase.reference,
        amountKobo: purchase.amountKobo,
        failureCode: "INVALID_SUPPLIER_FAILURE_RESPONSE",
      };
    }

    await refundFailedPurchase(
      purchase.id,
      supplierResult.failureCode,
      supplierResult.failureMessage,
    );

    return {
      status: "REFUNDED",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
      failureCode: supplierResult.failureCode,
    };
  }

  if (supplierResult.outcome === "UNKNOWN") {
    const failureCode =
      typeof supplierResult.failureCode === "string" &&
      supplierResult.failureCode.trim()
        ? supplierResult.failureCode
        : "SUPPLIER_RESPONSE_UNKNOWN";

    const failureMessage =
      typeof supplierResult.failureMessage === "string" &&
      supplierResult.failureMessage.trim()
        ? supplierResult.failureMessage
        : "The supplier outcome is uncertain. Manual reconciliation is required.";

    await markPurchaseForReview(
      purchase.id,
      failureCode,
      failureMessage,
    );

    return {
      status: "REVIEW_REQUIRED",
      duplicate: false,
      purchaseId: purchase.id,
      reference: purchase.reference,
      amountKobo: purchase.amountKobo,
      failureCode,
    };
  }

  // Any unrecognized supplier outcome is treated as uncertain.
  await markPurchaseForReview(
    purchase.id,
    "UNRECOGNIZED_SUPPLIER_OUTCOME",
    "The supplier returned an unrecognized transaction outcome.",
  );

  return {
    status: "REVIEW_REQUIRED",
    duplicate: false,
    purchaseId: purchase.id,
    reference: purchase.reference,
    amountKobo: purchase.amountKobo,
    failureCode: "UNRECOGNIZED_SUPPLIER_OUTCOME",
  };
}
