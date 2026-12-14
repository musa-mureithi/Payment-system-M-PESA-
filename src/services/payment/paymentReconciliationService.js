
import prisma from "../../config/db.js";
import { queryStkPush } from "./mpesaStkService.js";

const RECONCILIATION_COOLDOWN_MINUTES = 30;

// Convert the M-Pesa ResultCode into your PaymentStatus enum.
const getProviderStatus = (resultCode) => {
  switch (Number(resultCode)) {
    case 0:
      return "SUCCESS";
    case 1032:
      return "CANCELLED";
    case 1037:
      return "EXPIRED";
    default:
      return "FAILED";
  }
};

// Save an attempt where M-Pesa did not return a final transaction result.
const savePendingAttempt = async (payment, message) => {
  return prisma.$transaction(async (tx) => {
    const current = await tx.payment.findUnique({
      where: { id: payment.id },
    });

    if (!current) {
      throw new Error("Payment no longer exists.");
    }

    const reconciliation = await tx.paymentReconciliation.create({
      data: {
        paymentId: current.id,
        providerReference: current.checkoutRequestId,
        internalAmount: current.amount,
        providerAmount: null,
        internalStatus: current.status,
        providerStatus: null,
        status: "PENDING",
        discrepancy: message,
      },
    });

    await tx.payment.update({
      where: { id: current.id },
      data: {
        reconciliationStatus: "PENDING",
        reconciledAt: null,
        reconciliationNote: message,
      },
    });

    return {
      paymentId: current.id,
      status: "PENDING",
      message,
      reconciliationId: reconciliation.id,
    };
  });
};

// Reconcile one STK Push payment.
export const reconcileStkPayment = async (paymentId) => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
  });

  if (!payment) {
    throw new Error("Payment not found.");
  }

  if (!payment.checkoutRequestId) {
    throw new Error("Payment has no CheckoutRequestID.");
  }

  let providerResponse;

  try {
    providerResponse = await queryStkPush(payment.checkoutRequestId);
  } catch (error) {
    const providerMessage =
      error.darajaResponse?.errorMessage ||
      error.darajaResponse?.ResponseDescription ||
      error.message ||
      "M-Pesa STK query failed.";

    return savePendingAttempt(
      payment,
      `M-Pesa status could not be confirmed. Retry later. ${providerMessage}`
    );
  }

  // ResponseCode means the query request was accepted.
  // It is not the final payment result.
  if (
    providerResponse?.ResponseCode !== "0" ||
    providerResponse?.ResultCode === undefined ||
    providerResponse?.ResultCode === null
  ) {
    const message =
      providerResponse?.ResultDesc ||
      providerResponse?.ResponseDescription ||
      "M-Pesa has not returned a final transaction result.";

    return savePendingAttempt(payment, message);
  }

  const providerStatus = getProviderStatus(
    providerResponse.ResultCode
  );

  return prisma.$transaction(async (tx) => {
    // Re-read the payment inside the transaction because a callback
    // might have updated it while the M-Pesa query was running.
    const current = await tx.payment.findUnique({
      where: { id: paymentId },
    });

    if (!current) {
      throw new Error("Payment no longer exists.");
    }

    const internalStatus = current.status;
    let reconciliationStatus;
    let discrepancy = null;
    let updatedPaymentStatus = internalStatus;

    // M-Pesa says the customer paid.
    if (providerStatus === "SUCCESS") {
      if (
        (internalStatus === "SUCCESS" ||
          internalStatus === "REVERSED") &&
        current.mpesaReceiptNumber
      ) {
        reconciliationStatus = "MATCHED";
      } else if (internalStatus === "PENDING") {
        reconciliationStatus = "INVESTIGATING";
        discrepancy =
          "M-Pesa reports a successful payment, but the local payment " +
          "is still pending. The STK query does not provide the receipt " +
          "and callback metadata needed to safely confirm the payment.";
      } else {
        reconciliationStatus = "DISCREPANCY";
        discrepancy =
          `Local status is ${internalStatus}, but M-Pesa reports SUCCESS.`;
      }
    } else {
      // M-Pesa reports a final unsuccessful transaction.
      if (internalStatus === "PENDING") {
        // A final unsuccessful result can safely resolve a pending
        // payment without inventing a successful receipt.
        updatedPaymentStatus = providerStatus;
        reconciliationStatus = "RESOLVED";
        discrepancy =
          `Local payment was PENDING. M-Pesa confirmed ${providerStatus}; ` +
          "the local payment status has been updated.";
      } else if (internalStatus === providerStatus) {
        reconciliationStatus = "MATCHED";
      } else {
        reconciliationStatus = "DISCREPANCY";
        discrepancy =
          `Local status is ${internalStatus}, but M-Pesa reports ${providerStatus}.`;
      }
    }

    const now = new Date();

    // Update the payment only when a pending payment has a final
    // unsuccessful result, or when recording its reconciliation outcome.
    await tx.payment.update({
      where: { id: current.id },
      data: {
        status: updatedPaymentStatus,
        reconciliationStatus,
        reconciledAt: now,
        reconciliationNote:
          discrepancy || `Local and M-Pesa statuses: ${updatedPaymentStatus}.`,
      },
    });

    // Keep a history of every reconciliation attempt.
    const reconciliation = await tx.paymentReconciliation.create({
      data: {
        paymentId: current.id,
        providerReference: current.checkoutRequestId,
        internalAmount: current.amount,
        providerAmount: null,
        internalStatus,
        providerStatus,
        status: reconciliationStatus,
        discrepancy,
      },
    });

    return {
      paymentId: current.id,
      internalStatus,
      providerStatus,
      reconciliationStatus,
      reconciliationId: reconciliation.id,
      discrepancy,
    };
  });
};

// Batch reconciliation: checks eligible local STK Push records.
export const runPaymentReconciliationBatch = async (limit = 50) => {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);

  const cooldown = new Date(
    Date.now() - RECONCILIATION_COOLDOWN_MINUTES * 60 * 1000
  );

  const payments = await prisma.payment.findMany({
    where: {
      checkoutRequestId: { not: null },
      reconciliations: {
        none: {
          checkedAt: { gte: cooldown },
        },
      },
    },
    orderBy: { createdAt: "asc" },
    take: safeLimit,
  });

  const results = [];

  // Run sequentially to avoid sending a large burst of queries to Daraja.
  for (const payment of payments) {
    try {
      const result = await reconcileStkPayment(payment.id);
      results.push(result);
    } catch (error) {
      results.push({
        paymentId: payment.id,
        reconciliationStatus: "ERROR",
        message: error.message,
      });
    }
  }

  return {
    checked: results.length,
    matched: results.filter(
      (item) => item.reconciliationStatus === "MATCHED"
    ).length,
    resolved: results.filter(
      (item) => item.reconciliationStatus === "RESOLVED"
    ).length,
    discrepancies: results.filter(
      (item) => item.reconciliationStatus === "DISCREPANCY"
    ).length,
    investigating: results.filter(
      (item) => item.reconciliationStatus === "INVESTIGATING"
    ).length,
    pending: results.filter(
      (item) => item.reconciliationStatus === "PENDING"
    ).length,
    errors: results.filter(
      (item) => item.reconciliationStatus === "ERROR"
    ).length,
    results,
  };
};
