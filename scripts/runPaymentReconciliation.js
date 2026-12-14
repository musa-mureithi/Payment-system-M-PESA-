
import { runPaymentReconciliationBatch} from "../src/services/payment/paymentReconciliationService.js";

// when You run # npm run reconcile:payments it gives U all the stkpush summary of all the transactions
try {
  const result = await runPaymentReconciliationBatch(50);

  console.log("Payment reconciliation summary:");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Batch reconciliation failed:", error);
  process.exitCode = 1;
}
