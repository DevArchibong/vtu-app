/*
  Warnings:

  - A unique constraint covering the columns `[dataPurchaseId,type]` on the table `WalletTransaction` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "DataPurchaseStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCESSFUL', 'REFUNDED', 'REVIEW_REQUIRED');

-- AlterTable
ALTER TABLE "WalletTransaction" ADD COLUMN     "dataPurchaseId" TEXT;

-- CreateTable
CREATE TABLE "DataPurchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "dataBundleId" TEXT NOT NULL,
    "supplierProductId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "phoneNumber" TEXT NOT NULL,
    "amountKobo" INTEGER NOT NULL,
    "supplierCostKobo" INTEGER NOT NULL,
    "networkCode" TEXT NOT NULL,
    "networkName" TEXT NOT NULL,
    "bundleName" TEXT NOT NULL,
    "dataAmountMb" INTEGER NOT NULL,
    "validityDays" INTEGER NOT NULL,
    "dataType" "DataType" NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "supplierReference" TEXT,
    "status" "DataPurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "failureCode" TEXT,
    "failureMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DataPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DataPurchase_reference_key" ON "DataPurchase"("reference");

-- CreateIndex
CREATE INDEX "DataPurchase_userId_createdAt_idx" ON "DataPurchase"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "DataPurchase_walletId_status_idx" ON "DataPurchase"("walletId", "status");

-- CreateIndex
CREATE INDEX "DataPurchase_status_createdAt_idx" ON "DataPurchase"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DataPurchase_supplierProductId_idx" ON "DataPurchase"("supplierProductId");

-- CreateIndex
CREATE UNIQUE INDEX "DataPurchase_userId_idempotencyKey_key" ON "DataPurchase"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "DataPurchase_supplierCode_supplierReference_key" ON "DataPurchase"("supplierCode", "supplierReference");

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_dataPurchaseId_type_key" ON "WalletTransaction"("dataPurchaseId", "type");

-- AddForeignKey
ALTER TABLE "WalletTransaction" ADD CONSTRAINT "WalletTransaction_dataPurchaseId_fkey" FOREIGN KEY ("dataPurchaseId") REFERENCES "DataPurchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataPurchase" ADD CONSTRAINT "DataPurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataPurchase" ADD CONSTRAINT "DataPurchase_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataPurchase" ADD CONSTRAINT "DataPurchase_dataBundleId_fkey" FOREIGN KEY ("dataBundleId") REFERENCES "DataBundle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DataPurchase" ADD CONSTRAINT "DataPurchase_supplierProductId_fkey" FOREIGN KEY ("supplierProductId") REFERENCES "SupplierProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
