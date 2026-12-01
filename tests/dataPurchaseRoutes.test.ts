
import express from "express";
import request from "supertest";
import { randomUUID, randomInt } from "node:crypto";

import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { app } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { createAccessToken } from "../src/lib/tokens.js";
import type {
  DataSupplierProvider,
} from "../src/providers/dataSupplierProvider.js";
import { createDataPurchaseRouter } from "../src/routes/dataPurchase.js";

vi.setConfig({
  testTimeout: 15_000,
  hookTimeout: 15_000,
});

const INITIAL_BALANCE_KOBO = 10_000;
const BUNDLE_PRICE_KOBO = 1_500;

interface TestFixture {
  userId: string;
  walletId: string;
  bundleId: string;
  supplierCode: string;
  phoneNumber: string;
  token: string;
}

const createdUserIds: string[] = [];
const createdWalletIds: string[] = [];
const createdNetworkIds: string[] = [];
const createdBundleIds: string[] = [];
const createdSupplierIds: string[] = [];
const createdSupplierProductIds: string[] = [];

async function createTestFixture(
  balanceKobo = INITIAL_BALANCE_KOBO,
  role: "CUSTOMER" | "ADMIN" = "CUSTOMER",
): Promise<TestFixture> {
  const suffix = randomUUID().replace(/-/g, "");
  const phoneNumber = `080${randomInt(10_000_000, 99_999_999)}`;

  const user = await prisma.user.create({
    data: {
      fullName: `Purchase Route Test ${suffix}`,
      phoneNumber,
      passwordHash: "test-password-hash",
      role,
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
      code: `ROUTE_${suffix}`,
      name: `Route Test Network ${suffix}`,
      isActive: true,
    },
  });

  createdNetworkIds.push(network.id);

  const bundle = await prisma.dataBundle.create({
    data: {
      networkId: network.id,
      dataType: "SME",
      name: `Route Test Bundle ${suffix}`,
      dataAmountMb: 1024,
      validityDays: 30,
      sellingPriceKobo: BUNDLE_PRICE_KOBO,
      isActive: true,
    },
  });

  createdBundleIds.push(bundle.id);

  const supplierCode = `ROUTE_SUPPLIER_${suffix}`;

  const supplier = await prisma.supplier.create({
    data: {
      code: supplierCode,
      name: `Route Test Supplier ${suffix}`,
      isActive: true,
    },
  });

  createdSupplierIds.push(supplier.id);

  const supplierProduct = await prisma.supplierProduct.create({
    data: {
      dataBundleId: bundle.id,
      supplierId: supplier.id,
      supplierProductId: `ROUTE_PRODUCT_${suffix}`,
      costPriceKobo: 1_000,
      isAvailable: true,
    },
  });

  createdSupplierProductIds.push(supplierProduct.id);

  return {
    userId: user.id,
    walletId: wallet.id,
    bundleId: bundle.id,
    supplierCode,
    phoneNumber,
    token: createAccessToken(user.id, role),
  };
}

function createProvider(
  supplierCode: string,
  outcome: "SUCCESS" | "FAILED" = "SUCCESS",
): DataSupplierProvider {
  return {
    providerCode: supplierCode,

    purchaseData: vi.fn(async () => {
      if (outcome === "FAILED") {
        return {
          outcome: "FAILED" as const,
          failureCode: "DELIVERY_FAILED",
          failureMessage: "Supplier confirmed delivery failure.",
        };
      }

      return {
        outcome: "SUCCESS" as const,
        supplierReference: `SUP-${randomUUID()}`,
      };
    }),
  };
}

function createTestApp(provider: DataSupplierProvider) {
  const testApp = express();

  testApp.use(express.json());
  testApp.use("/api", createDataPurchaseRouter(provider));

  return testApp;
}

function purchaseRequest(
  testApp: express.Express,
  fixture: TestFixture,
  idempotencyKey = `ROUTE-${randomUUID()}`,
) {
  return request(testApp)
    .post("/api/data-purchases")
    .set("Authorization", `Bearer ${fixture.token}`)
    .set("Idempotency-Key", idempotencyKey)
    .send({
      dataBundleId: fixture.bundleId,
      phoneNumber: fixture.phoneNumber,
    });
}

async function getWalletBalance(walletId: string) {
  const wallet = await prisma.wallet.findUnique({
    where: { id: walletId },
    select: { balanceKobo: true },
  });

  if (!wallet) {
    throw new Error("Test wallet was not found.");
  }

  return wallet.balanceKobo;
}

afterEach(async () => {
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

describe("Data purchase routes", () => {
  describe("POST /api/data-purchases authentication", () => {
    it("rejects requests without authentication", async () => {
      const response = await request(app)
        .post("/api/data-purchases")
        .send({});

      expect(response.status).toBe(401);
    });

    it("rejects ADMIN accounts", async () => {
      const fixture = await createTestFixture(
        INITIAL_BALANCE_KOBO,
        "ADMIN",
      );

      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);

      const response = await purchaseRequest(
        testApp,
        fixture,
      );

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("CUSTOMER_ACCOUNT_REQUIRED");
      expect(provider.purchaseData).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/data-purchases validation", () => {
    it("rejects missing purchase details", async () => {
      const fixture = await createTestFixture();
      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);

      const response = await request(testApp)
        .post("/api/data-purchases")
        .set("Authorization", `Bearer ${fixture.token}`)
        .set("Idempotency-Key", `ROUTE-${randomUUID()}`)
        .send({});

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_PURCHASE_DETAILS");
    });

    it("rejects a missing idempotency key", async () => {
      const fixture = await createTestFixture();
      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);

      const response = await request(testApp)
        .post("/api/data-purchases")
        .set("Authorization", `Bearer ${fixture.token}`)
        .send({
          dataBundleId: fixture.bundleId,
          phoneNumber: fixture.phoneNumber,
        });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_IDEMPOTENCY_KEY");
    });

    it("returns 503 when no supplier is configured", async () => {
      const fixture = await createTestFixture();

      const response = await request(app)
        .post("/api/data-purchases")
        .set("Authorization", `Bearer ${fixture.token}`)
        .set("Idempotency-Key", `ROUTE-${randomUUID()}`)
        .send({
          dataBundleId: fixture.bundleId,
          phoneNumber: fixture.phoneNumber,
        });

      expect(response.status).toBe(503);
      expect(response.body.code).toBe("SUPPLIER_NOT_CONFIGURED");

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO,
      );
    });
  });

  describe("POST /api/data-purchases execution", () => {
    it("completes a successful purchase", async () => {
      const fixture = await createTestFixture();
      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);

      const response = await purchaseRequest(
        testApp,
        fixture,
      );

      expect(response.status).toBe(200);
      expect(response.body.purchase.status).toBe("SUCCESSFUL");
      expect(response.body.purchase.reference).toBeTruthy();
      expect(response.body.purchase.amountKobo).toBe(
        BUNDLE_PRICE_KOBO,
      );
      expect(response.body.purchase.amountNaira).toBe(
        BUNDLE_PRICE_KOBO / 100,
      );
      expect(response.body.purchase.duplicate).toBe(false);
      expect(response.body.purchase.supplierReference).toBeTruthy();

      expect(provider.purchaseData).toHaveBeenCalledTimes(1);

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );
    });

    it("does not submit a duplicate purchase to the supplier again", async () => {
      const fixture = await createTestFixture();
      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);
      const idempotencyKey = `ROUTE-${randomUUID()}`;

      const first = await purchaseRequest(
        testApp,
        fixture,
        idempotencyKey,
      );

      const second = await purchaseRequest(
        testApp,
        fixture,
        idempotencyKey,
      );

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);

      expect(second.body.purchase.duplicate).toBe(true);
      expect(second.body.purchase.id).toBe(
        first.body.purchase.id,
      );

      expect(provider.purchaseData).toHaveBeenCalledTimes(1);

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO - BUNDLE_PRICE_KOBO,
      );
    });

    it("rejects a purchase when the wallet balance is insufficient", async () => {
      const fixture = await createTestFixture(1_000);
      const provider = createProvider(fixture.supplierCode);
      const testApp = createTestApp(provider);

      const response = await purchaseRequest(
        testApp,
        fixture,
      );

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(
        "INSUFFICIENT_WALLET_BALANCE",
      );

      expect(provider.purchaseData).not.toHaveBeenCalled();

      expect(await getWalletBalance(fixture.walletId)).toBe(1_000);
    });

    it("refunds the wallet after a definitive supplier failure", async () => {
      const fixture = await createTestFixture();
      const provider = createProvider(
        fixture.supplierCode,
        "FAILED",
      );
      const testApp = createTestApp(provider);

      const response = await purchaseRequest(
        testApp,
        fixture,
      );

      expect(response.status).toBe(202);
      expect(response.body.purchase.status).toBe("REFUNDED");
      expect(response.body.purchase.failureCode).toBe(
        "DELIVERY_FAILED",
      );

      expect(await getWalletBalance(fixture.walletId)).toBe(
        INITIAL_BALANCE_KOBO,
      );

      const transactions = await prisma.walletTransaction.findMany({
        where: {
          walletId: fixture.walletId,
        },
        orderBy: {
          createdAt: "asc",
        },
      });

      expect(transactions).toHaveLength(2);
      expect(transactions.map((transaction) => transaction.type)).toEqual([
        "DEBIT",
        "CREDIT",
      ]);
    });
  });
});
