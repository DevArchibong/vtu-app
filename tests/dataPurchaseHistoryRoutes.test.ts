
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

import { prisma } from "../src/lib/prisma.js";
import { createAccessToken } from "../src/lib/tokens.js";
import { createDataPurchaseRouter } from "../src/routes/dataPurchase.js";

vi.setConfig({
  testTimeout: 15_000,
  hookTimeout: 15_000,
});

interface TestFixture {
  userId: string;
  walletId: string;
  bundleId: string;
  supplierProductId: string;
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
const createdPurchaseIds: string[] = [];

async function createTestFixture(): Promise<TestFixture> {
  const suffix = randomUUID().replace(/-/g, "");
  const phoneNumber = `080${randomInt(10_000_000, 99_999_999)}`;

  const user = await prisma.user.create({
    data: {
      fullName: `Purchase History Test ${suffix}`,
      phoneNumber,
      passwordHash: "test-password-hash",
      role: "CUSTOMER",
    },
  });
  createdUserIds.push(user.id);

  const wallet = await prisma.wallet.create({
    data: {
      userId: user.id,
      balanceKobo: 10_000,
    },
  });
  createdWalletIds.push(wallet.id);

  const network = await prisma.network.create({
    data: {
      code: `HISTORY_${suffix}`,
      name: `History Test Network ${suffix}`,
      isActive: true,
    },
  });
  createdNetworkIds.push(network.id);

  const bundle = await prisma.dataBundle.create({
    data: {
      networkId: network.id,
      dataType: "SME",
      name: `History Test Bundle ${suffix}`,
      dataAmountMb: 1024,
      validityDays: 30,
      sellingPriceKobo: 1500,
      isActive: true,
    },
  });
  createdBundleIds.push(bundle.id);

  const supplierCode = `HISTORY_SUPPLIER_${suffix}`;

  const supplier = await prisma.supplier.create({
    data: {
      code: supplierCode,
      name: `History Test Supplier ${suffix}`,
      isActive: true,
    },
  });
  createdSupplierIds.push(supplier.id);

  const supplierProduct = await prisma.supplierProduct.create({
    data: {
      dataBundleId: bundle.id,
      supplierId: supplier.id,
      supplierProductId: `HISTORY_PRODUCT_${suffix}`,
      costPriceKobo: 1000,
      isAvailable: true,
    },
  });
  createdSupplierProductIds.push(supplierProduct.id);

  return {
    userId: user.id,
    walletId: wallet.id,
    bundleId: bundle.id,
    supplierProductId: supplierProduct.id,
    supplierCode,
    phoneNumber,
    token: createAccessToken(user.id, "CUSTOMER"),
  };
}

async function createPurchase(
  fixture: TestFixture,
  overrides: {
    status?: "PROCESSING" | "SUCCESSFUL" | "REFUNDED" | "REVIEW_REQUIRED";
    reference?: string;
  } = {},
) {
  const purchase = await prisma.dataPurchase.create({
    data: {
      userId: fixture.userId,
      walletId: fixture.walletId,
      dataBundleId: fixture.bundleId,
      supplierProductId: fixture.supplierProductId,
      reference: overrides.reference ?? `HIST-${randomUUID()}`,
      idempotencyKey: `HIST-${randomUUID()}`,
      phoneNumber: fixture.phoneNumber,
      amountKobo: 1500,
      supplierCostKobo: 1000,
      networkCode: "HISTORY_TEST",
      networkName: "History Test Network",
      bundleName: "1GB History Test Bundle",
      dataAmountMb: 1024,
      validityDays: 30,
      dataType: "SME",
      supplierCode: fixture.supplierCode,
      status: overrides.status ?? "SUCCESSFUL",
    },
  });

  createdPurchaseIds.push(purchase.id);
  return purchase;
}

function createTestApp() {
  const testApp = express();

  testApp.use(express.json());
  testApp.use("/api", createDataPurchaseRouter(null));

  return testApp;
}

function authenticatedRequest(
  testApp: express.Express,
  fixture: TestFixture,
) {
  return request(testApp)
    .get("/api/data-purchases")
    .set("Authorization", `Bearer ${fixture.token}`);
}

function expectNoInternalSupplierInformation(purchase: Record<string, unknown>) {
  expect(purchase).not.toHaveProperty("supplierCostKobo");
  expect(purchase).not.toHaveProperty("supplierCostNaira");
  expect(purchase).not.toHaveProperty("supplierCode");
  expect(purchase).not.toHaveProperty("supplierReference");
  expect(purchase).not.toHaveProperty("supplierProductId");
  expect(purchase).not.toHaveProperty("failureCode");
  expect(purchase).not.toHaveProperty("failureMessage");
}

afterEach(async () => {
  if (createdPurchaseIds.length > 0) {
    await prisma.walletTransaction.deleteMany({
      where: {
        dataPurchaseId: { in: createdPurchaseIds },
      },
    });

    await prisma.dataPurchase.deleteMany({
      where: { id: { in: createdPurchaseIds } },
    });
  }

  if (createdWalletIds.length > 0) {
    await prisma.walletTransaction.deleteMany({
      where: {
        walletId: { in: createdWalletIds },
      },
    });
  }

  if (createdSupplierProductIds.length > 0) {
    await prisma.supplierProduct.deleteMany({
      where: { id: { in: createdSupplierProductIds } },
    });
  }

  if (createdBundleIds.length > 0) {
    await prisma.dataBundle.deleteMany({
      where: { id: { in: createdBundleIds } },
    });
  }

  if (createdSupplierIds.length > 0) {
    await prisma.supplier.deleteMany({
      where: { id: { in: createdSupplierIds } },
    });
  }

  if (createdNetworkIds.length > 0) {
    await prisma.network.deleteMany({
      where: { id: { in: createdNetworkIds } },
    });
  }

  if (createdWalletIds.length > 0) {
    await prisma.wallet.deleteMany({
      where: { id: { in: createdWalletIds } },
    });
  }

  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }

  createdPurchaseIds.length = 0;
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

describe("Data purchase history routes", () => {
  describe("GET /api/data-purchases", () => {
    it("rejects unauthenticated requests", async () => {
      const testApp = createTestApp();

      const response = await request(testApp)
        .get("/api/data-purchases");

      expect(response.status).toBe(401);
    });

    it("returns only the authenticated customer's purchases", async () => {
      const firstCustomer = await createTestFixture();
      const secondCustomer = await createTestFixture();

      const firstPurchase = await createPurchase(firstCustomer);
      await createPurchase(secondCustomer);

      const response = await authenticatedRequest(
        createTestApp(),
        firstCustomer,
      );

      expect(response.status).toBe(200);
      expect(response.body.purchases).toHaveLength(1);
      expect(response.body.purchases[0].id).toBe(firstPurchase.id);
      expect(response.body.pagination.total).toBe(1);
      expect(response.body.purchases[0].amountNaira).toBe(15);

      expectNoInternalSupplierInformation(response.body.purchases[0]);
    });

    it("returns paginated purchase history", async () => {
      const fixture = await createTestFixture();

      await createPurchase(fixture);
      await createPurchase(fixture);
      await createPurchase(fixture);

      const response = await authenticatedRequest(
        createTestApp(),
        fixture,
      ).query({ page: 1, limit: 2 });

      expect(response.status).toBe(200);
      expect(response.body.purchases).toHaveLength(2);
      expect(response.body.pagination).toEqual({
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
      });

      for (const purchase of response.body.purchases) {
        expectNoInternalSupplierInformation(purchase);
      }
    });

    it("rejects invalid pagination values", async () => {
      const fixture = await createTestFixture();

      const response = await authenticatedRequest(
        createTestApp(),
        fixture,
      ).query({ page: 0, limit: 100 });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe("INVALID_PAGINATION");
    });

    it("rejects ADMIN accounts", async () => {
      const fixture = await createTestFixture();

      const adminToken = createAccessToken(fixture.userId, "ADMIN");

      const response = await request(createTestApp())
        .get("/api/data-purchases")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("CUSTOMER_ACCOUNT_REQUIRED");
    });
  });

  describe("GET /api/data-purchases/:purchaseId", () => {
    it("returns the details of the customer's purchase", async () => {
      const fixture = await createTestFixture();
      const purchase = await createPurchase(fixture, {
        status: "SUCCESSFUL",
      });

      const response = await request(createTestApp())
        .get(`/api/data-purchases/${purchase.id}`)
        .set("Authorization", `Bearer ${fixture.token}`);

      expect(response.status).toBe(200);
      expect(response.body.purchase.id).toBe(purchase.id);
      expect(response.body.purchase.status).toBe("SUCCESSFUL");
      expect(response.body.purchase.amountKobo).toBe(1500);
      expect(response.body.purchase.amountNaira).toBe(15);

      expectNoInternalSupplierInformation(response.body.purchase);
    });

    it("does not allow customers to access another customer's purchase", async () => {
      const firstCustomer = await createTestFixture();
      const secondCustomer = await createTestFixture();

      const purchase = await createPurchase(secondCustomer);

      const response = await request(createTestApp())
        .get(`/api/data-purchases/${purchase.id}`)
        .set("Authorization", `Bearer ${firstCustomer.token}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("PURCHASE_NOT_FOUND");
    });

    it("returns 404 for a purchase that does not exist", async () => {
      const fixture = await createTestFixture();

      const response = await request(createTestApp())
        .get(`/api/data-purchases/${randomUUID()}`)
        .set("Authorization", `Bearer ${fixture.token}`);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("PURCHASE_NOT_FOUND");
    });

    it("rejects unauthenticated purchase detail requests", async () => {
      const fixture = await createTestFixture();
      const purchase = await createPurchase(fixture);

      const response = await request(createTestApp())
        .get(`/api/data-purchases/${purchase.id}`);

      expect(response.status).toBe(401);
    });
  });
});
