
import { randomUUID, randomInt } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { prisma } from "../src/lib/prisma.js";
import type {
  DataSupplierProvider,
} from "../src/providers/dataSupplierProvider.js";
import {
  reserveDataPurchase,
  executeDataPurchase,
} from "../src/services/dataPurchaseService.js";

// Allow additional time for database operations on slower machines.
vi.setConfig({
  testTimeout: 15_000,
  hookTimeout: 15_000,
});

const INITIAL_BALANCE_KOBO = 10_000;
const BUNDLE_PRICE_KOBO = 1_500;
const SUPPLIER_COST_KOBO = 1_000;

interface TestFixture {
  userId: string;
  walletId: string;
  networkId: string;
  bundleId: string;
  supplierId: string;
  supplierProductId: string;
  supplierCode: string;
  phoneNumber: string;
}

const createdUserIds: string[] = [];
const createdWalletIds: string[] = [];
const createdNetworkIds: string[] = [];
const createdBundleIds: string[] = [];
const createdSupplierIds: string[] = [];
const createdSupplierProductIds: string[] = [];

async function createTestFixture(
  balanceKobo = INITIAL_BALANCE_KOBO,
): Promise<TestFixture> {
  const suffix = randomUUID().replace(/-/g, "");
  const phoneNumber = `080${randomInt(10_000_000, 99_999_999)}`;

  const user = await prisma.user.create({
    data: {
      fullName: `Data Purchase Test ${suffix}`,
      phoneNumber,
      passwordHash: "test-password-hash",
    },
  });

  createdUserIds.push(user.id);

  const wallet = await prisma.wallet.create({
    data: {
      userId: user.id,
      balanceKobo,
    },
  });

  createdWalletIds.push(wallet.id);

  const network = await prisma.network.create({
    data: {
      code: `TEST_${suffix}`,
      name: `Test Network ${suffix}`,
      isActive: true,
    },
  });

  createdNetworkIds.push(network.id);

  const bundle = await prisma.dataBundle.create({
    data: {
      networkId: network.id,
      dataType: "SME",
      name: `Test 1GB Bundle ${suffix}`,
      dataAmountMb: 1024,
      validityDays: 30,
      sellingPriceKobo: BUNDLE_PRICE_KOBO,
      isActive: true,
    },
  });

  createdBundleIds.push(bundle.id);

  const supplierCode = `TEST_SUPPLIER_${suffix}`;

  const supplier = await prisma.supplier.create({
    data: {
      code: supplierCode,
      name: `Test Supplier ${suffix}`,
      isActive: true,
    },
  });

  createdSupplierIds.push(supplier.id);

  const supplierProduct = await prisma.supplierProduct.create({
    data: {
      dataBundleId: bundle.id,
      supplierId: supplier.id,
      supplierProductId: `PRODUCT_${suffix}`,
      costPriceKobo: SUPPLIER_COST_KOBO,
      isAvailable: true,
    },
  });

  createdSupplierProductIds.push(supplierProduct.id);

  return {
    userId: user.id,
    walletId: wallet.id,
    networkId: network.id,
    bundleId: bundle.id,
    supplierId: supplier.id,
    supplierProductId: supplierProduct.id,
    supplierCode,
    phoneNumber,
  };
}

function createPurchaseInput(fixture: TestFixture) {
  return {
    userId: fixture.userId,
    dataBundleId: fixture.bundleId,
    phoneNumber: fixture.phoneNumber,
    idempotencyKey: `TEST-${randomUUID()}`,
  };
}

function createSupplierProvider(
  supplierCode: string,
  outcome: "SUCCESS" | "FAILED" | "UNKNOWN" = "SUCCESS",
): DataSupplierProvider {
  return {
    providerCode: supplierCode,

    purchaseData: vi.fn(async () => {
      if (outcome === "SUCCESS") {
        return {
          outcome: "SUCCESS" as const,
          supplierReference: `SUP-${randomUUID()}`,
        };
      }

      if (outcome === "FAILED") {
        return {
          outcome: "FAILED" as const,
          failureCode: "DELIVERY_FAILED",
          failureMessage: "Supplier confirmed delivery failure.",
        };
      }

      return {
        outcome: "UNKNOWN" as const,
        failureCode: "SUPPLIER_TIMEOUT",
        failureMessage: "Supplier could not confirm the transaction.",
      };
    }),
  };
}

async function getWalletBalance(walletId: string): Promise<number> {
  const wallet = await prisma.wallet.findUnique({
    where: { id: walletId },
    select: { balanceKobo: true },
  });

  if (!wallet) {
    throw new Error("Test wallet was not found.");
  }

  return wallet.balanceKobo;
}

async function getPurchaseTransactions(purchaseId: string) {
  return prisma.walletTransaction.findMany({
    where: {
      dataPurchaseId: purchaseId,
    },
    orderBy: {
      createdAt: "asc",
    },
  });
}

describe("Data purchase service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    // Wallet transactions reference data purchases.
    // Delete them before deleting their parent purchases.
    if (createdWalletIds.length > 0) {
      await prisma.walletTransaction.deleteMany({
        where: {
          walletId: { in: createdWalletIds },
        },
      });
    }

    if (createdUserIds.length > 0) {
      await prisma.dataPurchase.deleteMany({
        where: {
          userId: { in: createdUserIds },
        },
      });
    }

    if (createdSupplierProductIds.length > 0) {
      await prisma.supplierProduct.deleteMany({
        where: {
          id: { in: createdSupplierProductIds },
        },
      });
    }

    if (createdBundleIds.length > 0) {
      await prisma.dataBundle.deleteMany({
        where: {
          id: { in: createdBundleIds },
        },
      });
    }

    if (createdSupplierIds.length > 0) {
      await prisma.supplier.deleteMany({
        where: {
          id: { in: createdSupplierIds },
        },
      });
    }

    if (createdNetworkIds.length > 0) {
      await prisma.network.deleteMany({
        where: {
          id: { in: createdNetworkIds },
        },
      });
    }

    if (createdWalletIds.length > 0) {
      await prisma.wallet.deleteMany({
        where: {
          id: { in: createdWalletIds },
        },
      });
    }

    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: {
          id: { in: createdUserIds },
        },
      });
    }

    createdUserIds.length = 0;
    createdWalletIds.length = 0;
    createdNetworkIds.length = 0;
    createdBundleIds.length = 0;
    createdSupplierIds.length = 0;
    createdSupplierProductIds.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe("reserveDataPurchase", () => {
    it("rejects purchases when no supplier provider is configured", async () => {
      await expect(
        reserveDataPurchase(
          {
            userId: "test-user",
            dataBundleId: "test-bundle",
            phoneNumber: "08031234567",
            idempotencyKey: "TEST-KEY-123",
          },
          null,
        ),
      ).rejects.toMatchObject({
        code: "SUPPLIER_NOT_CONFIGURED",
      });
    });

    it("rejects a supplier provider that does not match the selected supplier", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider("WRONG_SUPPLIER");

      await expect(
        reserveDataPurchase(
          createPurchaseInput(fixture),
          provider,
        ),
      ).rejects.toMatchObject({
        code: "SUPPLIER_PROVIDER_MISMATCH",
      });

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO,
      );

      const purchases = await prisma.dataPurchase.findMany({
        where: {
          userId: fixture.userId,
        },
      });

      expect(purchases).toHaveLength(0);
    });

    it("rejects a purchase when the wallet balance is insufficient", async () => {
      const fixture = await createTestFixture(1_000);
      const provider = createSupplierProvider(fixture.supplierCode);

      await expect(
        reserveDataPurchase(
          createPurchaseInput(fixture),
          provider,
        ),
      ).rejects.toMatchObject({
        code: "INSUFFICIENT_WALLET_BALANCE",
      });

      expect(await getWalletBalance(fixture.walletId)).toBe(1_000);

      const purchases = await prisma.dataPurchase.findMany({
        where: {
          userId: fixture.userId,
        },
      });

      expect(purchases).toHaveLength(0);

      const transactions = await prisma.walletTransaction.findMany({
        where: {
          walletId: fixture.walletId,
        },
      });

      expect(transactions).toHaveLength(0);
    });

    it("reserves a purchase and debits the wallet exactly once", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(fixture.supplierCode);
      const input = createPurchaseInput(fixture);

      const result = await reserveDataPurchase(input, provider);

      expect(result.status).toBe("PROCESSING");
      expect(result.duplicate).toBe(false);

      if (result.duplicate || result.status !== "PROCESSING") {
        throw new Error("Expected a new purchase reservation.");
      }

      expect(result.amountKobo).toBe(BUNDLE_PRICE_KOBO);
      expect(result.balanceAfterKobo).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      const purchase = await prisma.dataPurchase.findUnique({
        where: {
          id: result.purchaseId,
        },
      });

      expect(purchase).not.toBeNull();
      expect(purchase?.status).toBe("PROCESSING");
      expect(purchase?.phoneNumber).toBe(
        "+234" + fixture.phoneNumber.slice(1),
      );
      expect(purchase?.amountKobo).toBe(BUNDLE_PRICE_KOBO);
      expect(purchase?.supplierCostKobo).toBe(SUPPLIER_COST_KOBO);

      const transactions = await getPurchaseTransactions(
        result.purchaseId,
      );

      expect(transactions).toHaveLength(1);
      expect(transactions[0].type).toBe("DEBIT");
      expect(transactions[0].amountKobo).toBe(BUNDLE_PRICE_KOBO);
    });

    it("does not debit the wallet twice for the same idempotency key", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(fixture.supplierCode);
      const input = createPurchaseInput(fixture);

      const first = await reserveDataPurchase(input, provider);
      const second = await reserveDataPurchase(input, provider);

      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);

      expect(second.purchaseId).toBe(first.purchaseId);
      expect(second.reference).toBe(first.reference);

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      const transactions = await getPurchaseTransactions(
        first.purchaseId,
      );

      expect(transactions).toHaveLength(1);
    });
  });

  describe("executeDataPurchase", () => {
    it("marks a confirmed supplier success as SUCCESSFUL", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(fixture.supplierCode);
      const input = createPurchaseInput(fixture);

      const result = await executeDataPurchase(input, provider);

      expect(result.status).toBe("SUCCESSFUL");

      if (result.duplicate || result.status !== "SUCCESSFUL") {
        throw new Error("Expected a successful purchase.");
      }

      expect(result.supplierReference).toBeTruthy();
      expect(provider.purchaseData).toHaveBeenCalledTimes(1);

      expect(provider.purchaseData).toHaveBeenCalledWith(
        expect.objectContaining({
          phoneNumber: "+234" + fixture.phoneNumber.slice(1),
          supplierProductCode: expect.any(String),
        }),
      );

      const purchase = await prisma.dataPurchase.findUnique({
        where: {
          id: result.purchaseId,
        },
      });

      expect(purchase?.status).toBe("SUCCESSFUL");
      expect(purchase?.supplierReference).toBe(
        result.supplierReference,
      );

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      const transactions = await getPurchaseTransactions(
        result.purchaseId,
      );

      expect(transactions).toHaveLength(1);
      expect(transactions[0].type).toBe("DEBIT");
    });

    it("automatically refunds the wallet after a definitive supplier failure", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(
        fixture.supplierCode,
        "FAILED",
      );

      const result = await executeDataPurchase(
        createPurchaseInput(fixture),
        provider,
      );

      expect(result.status).toBe("REFUNDED");

      if (result.duplicate || result.status !== "REFUNDED") {
        throw new Error("Expected the purchase to be refunded.");
      }

      expect(result.failureCode).toBe("DELIVERY_FAILED");

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO,
      );

      const purchase = await prisma.dataPurchase.findUnique({
        where: {
          id: result.purchaseId,
        },
      });

      expect(purchase?.status).toBe("REFUNDED");
      expect(purchase?.failureCode).toBe("DELIVERY_FAILED");

      const transactions = await getPurchaseTransactions(
        result.purchaseId,
      );

      expect(transactions).toHaveLength(2);

      expect(transactions.map((transaction) => transaction.type)).toEqual([
        "DEBIT",
        "CREDIT",
      ]);

      expect(transactions[0].amountKobo).toBe(BUNDLE_PRICE_KOBO);
      expect(transactions[1].amountKobo).toBe(BUNDLE_PRICE_KOBO);
    });

    it("does not refund a purchase when the supplier outcome is UNKNOWN", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(
        fixture.supplierCode,
        "UNKNOWN",
      );

      const result = await executeDataPurchase(
        createPurchaseInput(fixture),
        provider,
      );

      expect(result.status).toBe("REVIEW_REQUIRED");

      if (result.duplicate || result.status !== "REVIEW_REQUIRED") {
        throw new Error("Expected manual review.");
      }

      expect(result.failureCode).toBe("SUPPLIER_TIMEOUT");

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      const purchase = await prisma.dataPurchase.findUnique({
        where: {
          id: result.purchaseId,
        },
      });

      expect(purchase?.status).toBe("REVIEW_REQUIRED");

      const transactions = await getPurchaseTransactions(
        result.purchaseId,
      );

      expect(transactions).toHaveLength(1);
      expect(transactions[0].type).toBe("DEBIT");
    });

    it("does not refund when the supplier request throws a network error", async () => {
      const fixture = await createTestFixture();

      const provider: DataSupplierProvider = {
        providerCode: fixture.supplierCode,
        purchaseData: vi.fn().mockRejectedValue(
          new Error("Connection timed out"),
        ),
      };

      const result = await executeDataPurchase(
        createPurchaseInput(fixture),
        provider,
      );

      expect(result.status).toBe("REVIEW_REQUIRED");

      if (result.duplicate || result.status !== "REVIEW_REQUIRED") {
        throw new Error("Expected manual review.");
      }

      expect(result.failureCode).toBe(
        "SUPPLIER_RESPONSE_UNKNOWN",
      );

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );

      const purchase = await prisma.dataPurchase.findUnique({
        where: {
          id: result.purchaseId,
        },
      });

      expect(purchase?.status).toBe("REVIEW_REQUIRED");

      const transactions = await getPurchaseTransactions(
        result.purchaseId,
      );

      expect(transactions).toHaveLength(1);
    });

    it("does not submit the supplier request again for a duplicate purchase", async () => {
      const fixture = await createTestFixture();
      const provider = createSupplierProvider(fixture.supplierCode);
      const input = createPurchaseInput(fixture);

      const first = await executeDataPurchase(input, provider);
      const second = await executeDataPurchase(input, provider);

      expect(first.status).toBe("SUCCESSFUL");
      expect(second.duplicate).toBe(true);

      expect(provider.purchaseData).toHaveBeenCalledTimes(1);

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );
    });
  });
})