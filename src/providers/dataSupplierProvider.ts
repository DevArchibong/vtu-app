
export interface DataSupplierPurchaseInput {
    // Our internal purchase reference, used for tracking and reconciliation.
    internalReference: string;
  
    // Customer's destination phone number.
    phoneNumber: string;
  
    // The supplier's own product identifier.
    supplierProductCode: string;
  }
  
  export type DataSupplierPurchaseResult =
    | {
        outcome: "SUCCESS";
        supplierReference: string;
      }
    | {
        // Supplier has definitively confirmed that delivery failed.
        outcome: "FAILED";
        failureCode: string;
        failureMessage: string;
      }
    | {
        // Supplier's response is uncertain. Do not automatically refund.
        outcome: "UNKNOWN";
        failureCode: string;
        failureMessage: string;
      };
  
  export interface DataSupplierProvider {
    readonly providerCode: string;
  
    purchaseData(
      input: DataSupplierPurchaseInput,
    ): Promise<DataSupplierPurchaseResult>;
  }