
import { prisma } from "../lib/prisma.js";

export class DataSupplierError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = "DataSupplierError";
  }
}

/**
 * Select the lowest-cost active supplier product
 * available for the requested data bundle.
 */
export async function selectDataSupplier(dataBundleId: string) {
  const supplierProduct = await prisma.supplierProduct.findFirst({
    where: {
      dataBundleId,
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
    throw new DataSupplierError(
      "No active supplier is available for this data bundle.",
      "NO_AVAILABLE_SUPPLIER",
    );
  }

  return {
    supplierProductId: supplierProduct.id,
    supplierProductCode: supplierProduct.supplierProductId,
    supplierCode: supplierProduct.supplier.code,
    supplierName: supplierProduct.supplier.name,
    supplierCostKobo: supplierProduct.costPriceKobo,
  };
}
