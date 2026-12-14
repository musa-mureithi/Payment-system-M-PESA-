import express from "express";
import authenticate from "../middleware/authMiddleware.js";
import {
    makePayment,
    stkCallback,
    getPayment,
    requestRefund,
    reversalResultCallback,
    reversalTimeoutCallback,
    requestRefundReconciliation,
    reversalStatusResultCallback,
    reversalStatusTimeoutCallback,
    requestPaymentReconciliation,
   reconcilePayment
} from "../controllers/paymentController.js";

const router = express.Router();

// Safaricom callbacks are protected by the callback token in the configured URL.
router.post("/callback", stkCallback);
router.post("/reversal/result", reversalResultCallback);
router.post("/reversal/timeout", reversalTimeoutCallback);
router.post("/reversal/status/result", reversalStatusResultCallback);
router.post("/reversal/status/timeout", reversalStatusTimeoutCallback);


// Customer endpoints 
router.post("/stkpush",authenticate, makePayment);
router.get("/:paymentId",authenticate, getPayment);
router.post("/:paymentId/refund",authenticate, requestRefund);
router.post("/:paymentId/reconcile",authenticate,reconcilePayment, requestPaymentReconciliation);
router.post("/refunds/:refundId/reconcile",authenticate, requestRefundReconciliation);

export default router;
