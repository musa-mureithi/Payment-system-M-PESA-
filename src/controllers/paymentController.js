import crypto from "node:crypto";
import prisma from "../config/db.js";
import {reconcileStkPayment} from "../services/payment/paymentReconciliationService.js";
import { initiateStkPush, queryStkPush } from "../services/payment/mpesaStkService.js";
import { requestMpesaReversal } from "../services/payment/mpesaReversalService.js";
import { requestTransactionStatus } from "../services/payment/mpesaTransactionStatusService.js";
import { verifyCallbackToken } from "../services/payment/mpesaCommon.js";

const normalizeKenyanPhone = (value) => {
    let phone = String(value ?? "").replace(/[\\s-]/g, "");
    if (phone.startsWith("+")) phone = phone.slice(1);
    if (phone.startsWith("0")) phone = `254${phone.slice(1)}`;
    return /^254[17]\d{8}$/.test(phone) ? phone : null;
};

const callbackStatus = (code) => {
    if (Number(code) === 0) return "SUCCESS";
    if (Number(code) === 1032) return "CANCELLED";
    return "FAILED";
};

const readStkMetadata = (items = []) => {
    const result = {};
    for (const item of items) {
        if (item?.Name) result[item.Name] = item.Value;
    }
    return result;
};

export const processStkCallback = async (callback) => {
    const code = Number(callback.ResultCode);
    const status = callbackStatus(code);
    const metadata = readStkMetadata(callback.CallbackMetadata?.Item || []);
    const receipt = metadata.MpesaReceiptNumber ? String(metadata.MpesaReceiptNumber) : null;

    return prisma.$transaction(async (tx) => {
        const payment = await tx.payment.findUnique({
            where: { checkoutRequestId: callback.CheckoutRequestID }
        });
        if (!payment) return false;
        if (payment.status !== "PENDING") return true;

        if (code === 0 && !receipt) {
            await tx.payment.update({
                where: { id: payment.id },
                data: { submissionError: "Successful callback did not include an M-Pesa receipt; manual reconciliation required." }
            });
            return true;
        }

        const callbackAmount = metadata.Amount === undefined ? null : Number(metadata.Amount);
        const callbackPhone = metadata.PhoneNumber === undefined ? null : String(metadata.PhoneNumber);
        if ((callbackAmount !== null && callbackAmount !== Number(payment.amount)) ||
            (callbackPhone && callbackPhone !== payment.phoneNumber)) {
            await tx.payment.update({
                where: { id: payment.id },
                data: { submissionError: "Callback details did not match the stored payment; manual reconciliation required." }
            });
            return true;
        }

        await tx.payment.update({
            where: { id: payment.id },
            data: {
                status,
                callbackResultCode: code,
                callbackResultDesc: String(callback.ResultDesc || ""),
                callbackReceivedAt: new Date(),
                mpesaReceiptNumber: receipt,
                submissionError: null
            }
        });
        return true;
    });
};

// POST /api/payments/stkpush
export const makePayment = async (req, res) => {
    const userId = Number(req.user?.id);
    const phoneNumber = normalizeKenyanPhone(req.body.phoneNumber);
    const amount = Number(req.body.amount);
    const purchaseReference = String(req.body.purchaseReference || "").trim();
    const key = req.get("Idempotency-Key");

    if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ success: false, message: "Invalid authenticated user" });
    }
    if (!phoneNumber) {
        return res.status(400).json({ success: false, message: "Enter a valid Kenyan phone number, e.g. 0712345678" });
    }
    if (!Number.isInteger(amount) || amount < 1 || amount > 250000) {
        return res.status(400).json({ success: false, message: "Amount must be a whole number between 1 and 250000 KSh" });
    }
    if (purchaseReference.length < 8 || purchaseReference.length > 100) {
        return res.status(400).json({ success: false, message: "A purchaseReference of 8–100 characters is required. Reuse it for retries of the same intended purchase." });
    }
    if (!key || key.length < 8 || key.length > 128) {
        return res.status(400).json({ success: false, message: "Send a unique Idempotency-Key header (8–128 characters). Reuse it only when retrying the same payment." });
    }

    const accountReference = `PAY${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const transactionDesc = "Payment";
    const requestHash = crypto
        .createHash("sha256")
        .update(`${userId}|${phoneNumber}|${amount}|${purchaseReference}`)
        .digest("hex");

    let payment;
    let isNew = false;

    try {
        payment = await prisma.$transaction(async (tx) => {
            const existing = await tx.idempotency.findUnique({
                where: { key },
                include: { payment: true }
            });

            if (existing) {
                if (existing.requestHash !== requestHash) {
                    const error = new Error("This idempotency key was already used with different payment details.");
                    error.statusCode = 409;
                    throw error;
                }
                if (existing.expiresAt <= new Date()) {
                    const error = new Error("This idempotency key has expired. Generate a new key for a new payment attempt.");
                    error.statusCode = 409;
                    throw error;
                }
                if (!existing.payment) {
                    const error = new Error("This payment request is already being prepared. Retry shortly using the same key.");
                    error.statusCode = 409;
                    throw error;
                }
                if (existing.payment.userId !== userId) {
                    const error = new Error("Idempotency key does not belong to this user.");
                    error.statusCode = 409;
                    throw error;
                }
                return existing.payment;
            }

            // A business-level purchase reference prevents a second STK attempt
            // for the same intended purchase while the first is pending or successful.
            const existingPurchase = await tx.payment.findFirst({
                where: {
                    userId,
                    purchaseReference,
                    status: { in: ["PENDING", "SUCCESS"] }
                },
                orderBy: { createdAt: "desc" }
            });
            if (existingPurchase) {
                if (Number(existingPurchase.amount) !== amount || existingPurchase.phoneNumber !== phoneNumber) {
                    const error = new Error("This purchase reference is already associated with a different amount or phone number.");
                    error.statusCode = 409;
                    throw error;
                }
                return existingPurchase;
            }

            const idem = await tx.idempotency.create({
                data: {
                    key,
                    requestHash,
                    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
                }
            });

            const created = await tx.payment.create({
                data: {
                    userId,
                    idempotencyId: idem.id,
                    amount,
                    purchaseReference,
                    phoneNumber,
                    accountReference,
                    transactionDesc,
                    status: "PENDING"
                }
            });
            isNew = true;
            return created;
        }, { isolationLevel: "Serializable" });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        if (error.code === "P2002" || error.code === "P2034") {
            return res.status(409).json({ success: false, message: "This payment request is already being processed. Retry with the same Idempotency-Key." });
        }
        console.error("Payment database error:", error);
        return res.status(500).json({ success: false, message: "Could not create payment record." });
    }

    // Never send a second STK Push for an existing idempotency key.
    if (!isNew) {
        return res.status(200).json({
            success: true,
            reused: true,
            message: "This payment request already exists. No second STK Push was sent.",
            payment: {
                id: payment.id,
                amount: payment.amount.toString(),
                status: payment.status,
                checkoutRequestId: payment.checkoutRequestId
            }
        });
    }

    try {
        const stk = await initiateStkPush({
            phoneNumber,
            amount,
            accountReference,
            transactionDesc
        });

        const updated = await prisma.payment.update({
            where: { id: payment.id },
            data: {
                merchantRequestId: stk.MerchantRequestID,
                checkoutRequestId: stk.CheckoutRequestID,
                submissionError: null
            }
        });

        const earlyCallback = await prisma.stkCallbackEvent.findUnique({
            where: { checkoutRequestId: stk.CheckoutRequestID }
        });
        if (earlyCallback && !earlyCallback.processedAt) {
            const callback = earlyCallback.payload?.Body?.stkCallback;
            if (callback && await processStkCallback(callback)) {
                await prisma.stkCallbackEvent.update({
                    where: { id: earlyCallback.id },
                    data: { processedAt: new Date() }
                });
            }
        }

        return res.status(202).json({
            success: true,
            message: "STK Push accepted by Safaricom. This is not yet confirmation of payment.",
            payment: {
                id: updated.id,
                amount: updated.amount.toString(),
                status: updated.status,
                checkoutRequestId: updated.checkoutRequestId
            }
        });
    } catch (error) {
    // Capture the actual response from Safaricom
    const mpesaError = error.response?.data;

    console.error("STK Push error:", {
        message: error.message,
        status: error.response?.status,
        safaricomResponse: mpesaError
    });

    // Determine whether Safaricom definitively rejected the request
    if (error.definitive) {
        await prisma.payment.update({
            where: { id: payment.id },
            data: {
                status: "FAILED",
                submissionError: JSON.stringify(
                    mpesaError || error.message
                )
            }
        }).catch(console.error);

        return res.status(502).json({
            success: false,
            message: "Safaricom rejected the STK Push request.",
            paymentId: payment.id,
            error: mpesaError || error.message
        });
    }

    // Unknown outcome: keep payment pending for reconciliation
    return res.status(202).json({
        success: false,
        message: "Payment submission outcome is unknown. Check payment status before retrying.",
        paymentId: payment.id
    });
    }}

// Safaricom callback: POST /api/payments/callback?token=...
export const stkCallback = async (req, res) => {
    console.log("MPESA CALLBACK RECEIVED");
    console.log(JSON.stringify(req.body, null, 2));

    if (!verifyCallbackToken(req)) {
        console.error("M-Pesa callback token verification failed");
        return res.status(403).json({
            ResultCode: 1,
            ResultDesc: "Forbidden"
        });
    }

    try {
        const callback = req.body?.Body?.stkCallback;

        if (!callback?.CheckoutRequestID || callback.ResultCode === undefined) {
            return res.status(400).json({
                ResultCode: 1,
                ResultDesc: "Invalid callback payload"
            });
        }

        const matched = await processStkCallback(callback);

        if (!matched) {
            await prisma.stkCallbackEvent.upsert({
                where: {
                    checkoutRequestId: callback.CheckoutRequestID
                },
                create: {
                    checkoutRequestId: callback.CheckoutRequestID,
                    payload: req.body
                },
                update: {}
            });

            console.warn(
                "Stored unmatched callback:",
                callback.CheckoutRequestID
            );
        }

        return res.status(200).json({
            ResultCode: 0,
            ResultDesc: "Accepted"
        });

    } catch (error) {
        console.error("STK callback processing error:", error);

        return res.status(500).json({
            ResultCode: 1,
            ResultDesc: "Callback processing failed"
        });
    }
};

// GET /api/payments/:paymentId
export const getPayment = async (req, res) => {
    const paymentId = Number(req.params.paymentId);
    const userId = Number(req.user?.id);

    if (!Number.isInteger(paymentId) || paymentId <= 0) {
        return res.status(400).json({ message: "Invalid payment ID" });
    }
    if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ message: "Invalid authenticated user" });
    }

    try {
        const payment = await prisma.payment.findFirst({
            where: { id: paymentId, userId },
            include: {
                refunds: {
                    orderBy: { createdAt: "desc" }
                },
                reconciliations: {
                    orderBy: { checkedAt: "desc" }
                }
            }
        });

        if (!payment) {
            return res.status(404).json({ message: "Payment not found" });
        }

        return res.status(200).json({
            success: true,
            payment: {
                ...payment,
                amount: Number(payment.amount),
                refunds: payment.refunds.map((refund) => ({
                    ...refund,
                    amount: Number(refund.amount)
                })),
                reconciliations: payment.reconciliations.map((reconciliation) => ({
                    ...reconciliation,
                    internalAmount: Number(reconciliation.internalAmount),
                    providerAmount: reconciliation.providerAmount === null
                        ? null
                        : Number(reconciliation.providerAmount)
                }))
            }
        });
    } catch (error) {
        console.error("Get payment error:", error);
        return res.status(500).json({ message: "Could not retrieve payment" });
    }
};

// POST /api/payments/:paymentId/refund
export const requestRefund = async (req, res) => {
    const paymentId = Number(req.params.paymentId);
    const userId = Number(req.user.id);
    const amount = Number(req.body.amount);
    const refundKey = req.get("Idempotency-Key");

    if (!refundKey || refundKey.length < 8 || refundKey.length > 128) {
        return res.status(400).json({ message: "Send a unique Idempotency-Key header for this refund. Reuse it when retrying the same refund." });
    }
    if (!Number.isInteger(paymentId) || paymentId <= 0) return res.status(400).json({ message: "Invalid payment ID" });
    if (!Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({ message: "Refund amount must be a whole number of KSh greater than zero." });
    }

    let refund;
    let isNewRefund = false;
    try {
        refund = await prisma.$transaction(async (tx) => {
            const existingRefund = await tx.refund.findUnique({ where: { idempotencyKey: refundKey } });
            if (existingRefund) {
                if (existingRefund.userId !== userId || existingRefund.paymentId !== paymentId || Number(existingRefund.amount) !== amount) {
                    const error = new Error("This refund idempotency key was already used with different details.");
                    error.statusCode = 409;
                    throw error;
                }
                return existingRefund;
            }

            const payment = await tx.payment.findFirst({
                where: { id: paymentId, userId },
                include: { refunds: true }
            });
            if (!payment) {
                const error = new Error("Payment not found");
                error.statusCode = 404;
                throw error;
            }
            if (payment.status !== "SUCCESS" || !payment.mpesaReceiptNumber) {
                const error = new Error("Only confirmed successful payments with an M-Pesa receipt can be refunded.");
                error.statusCode = 409;
                throw error;
            }

            const reserved = payment.refunds
                .filter(r => ["PENDING", "PROCESSING", "SUCCESS"].includes(r.status))
                .reduce((sum, r) => sum + Number(r.amount), 0);

            if (reserved + amount > Number(payment.amount) + 0.000001) {
                const error = new Error("Refund amount exceeds the remaining refundable payment amount.");
                error.statusCode = 409;
                throw error;
            }

            const createdRefund = await tx.refund.create({
                data: { userId, paymentId, amount, idempotencyKey: refundKey, status: "PENDING" }
            });
            isNewRefund = true;
            return createdRefund;
        }, { isolationLevel: "Serializable" });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
        if (error.code === "P2034") {
            return res.status(409).json({ message: "Another refund request is being processed. Retry with the same Idempotency-Key." });
        }
        console.error("Refund creation error:", error);
        return res.status(500).json({ message: "Could not create refund request." });
    }

    if (!isNewRefund) {
        return res.status(200).json({
            message: "This refund request already exists. No second reversal was submitted.",
            refund
        });
    }

    try {
        await prisma.refund.update({ where: { id: refund.id }, data: { status: "PROCESSING" } });
        const reversal = await requestMpesaReversal({
            transactionId: (await prisma.payment.findUnique({ where: { id: paymentId } })).mpesaReceiptNumber,
            amount,
            occasion: `Refund ${refund.id}`
        });

        const updated = await prisma.refund.update({
            where: { id: refund.id },
            data: {
                conversationId: reversal.ConversationID || null,
                originatorConversationId: reversal.OriginatorConversationID || null
            }
        });

        return res.status(202).json({
            message: "Refund request submitted to Safaricom. It is not refunded until Safaricom confirms the result.",
            refund: updated
        });
    } catch (error) {
        console.error("M-Pesa reversal submission error:", error.message);
        if (error.definitive) {
            await prisma.refund.update({
                where: { id: refund.id },
                data: { status: "FAILED", resultDescription: error.message }
            }).catch(console.error);
            return res.status(502).json({ message: "Safaricom rejected the reversal request.", refundId: refund.id });
        }
        // Leave PROCESSING because the request may have reached Safaricom despite a network timeout.
        return res.status(202).json({
            message: "The reversal outcome is uncertain. The refund remains PROCESSING and must be reconciled; do not submit another refund.",
            refundId: refund.id
        });
    }
};

export const reversalResultCallback = async (req, res) => {
    if (!verifyCallbackToken(req)) return res.status(403).json({ ResultCode: 1, ResultDesc: "Forbidden" });

    try {
        const result = req.body?.Result || req.body?.result;
        if (!result) return res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid reversal callback" });

        const originatorId = result.OriginatorConversationID;
        const conversationId = result.ConversationID;
        const refund = originatorId
            ? await prisma.refund.findFirst({ where: { originatorConversationId: originatorId } })
            : conversationId
                ? await prisma.refund.findFirst({ where: { conversationId } })
                : null;

        if (!refund) {
            console.error("Unmatched reversal callback:", result);
            return res.status(200).json({ ResultCode: 0, ResultDesc: "Acknowledged" });
        }
        if (["SUCCESS", "FAILED"].includes(refund.status)) {
            return res.status(200).json({ ResultCode: 0, ResultDesc: "Already processed" });
        }

        const code = Number(result.ResultCode);
        await prisma.$transaction(async (tx) => {
            await tx.refund.update({
                where: { id: refund.id },
                data: {
                    status: code === 0 ? "SUCCESS" : "FAILED",
                    resultCode: Number.isFinite(code) ? code : null,
                    resultDescription: String(result.ResultDesc || ""),
                    resultReceivedAt: new Date(),
                    conversationId: conversationId || refund.conversationId,
                    originatorConversationId: originatorId || refund.originatorConversationId
                }
            });

            if (code === 0) {
                const totals = await tx.refund.aggregate({
                    where: { paymentId: refund.paymentId, status: "SUCCESS" },
                    _sum: { amount: true }
                });
                const payment = await tx.payment.findUnique({ where: { id: refund.paymentId } });
                if (payment && Number(totals._sum.amount || 0) >= Number(payment.amount)) {
                    await tx.payment.update({
                        where: { id: payment.id },
                        data: { status: "REVERSED" }
                    });
                }
            }
        });

        return res.status(200).json({ ResultCode: 0, ResultDesc: "Accepted" });
    } catch (error) {
        console.error("Reversal callback error:", error);
        return res.status(500).json({ ResultCode: 1, ResultDesc: "Callback processing failed" });
    }
};

//checks for the status of all other transactions but not pending i.e. compares the safaricom db and the payment db and sees if they match the transaction.
export const requestRefundReconciliation = async (req, res) => {
    const refundId = Number(req.params.refundId);
    const refund = await prisma.refund.findFirst({
        where: { id: refundId, userId: Number(req.user.id) }
    });
    if (!refund) return res.status(404).json({ message: "Refund not found" });
    if (refund.status !== "PROCESSING" || !refund.conversationId) {
        return res.status(409).json({ message: "This refund is not ready for transaction-status reconciliation." });
    }
    if (refund.statusQueryRequestedAt && Date.now() - refund.statusQueryRequestedAt.getTime() < 30 * 60 * 1000) {
        return res.status(429).json({ message: "A refund status query was already submitted recently. Wait for its callback." });
    }

    try {
        const query = await requestTransactionStatus({
            originalConversationId: refund.conversationId
        });
        const updated = await prisma.refund.update({
            where: { id: refund.id },
            data: {
                statusQueryOriginatorConversationId: query.OriginatorConversationID,
                statusQueryRequestedAt: new Date()
            }
        });
        return res.status(202).json({
            message: "Safaricom transaction-status query submitted. Await its callback before changing the refund status.",
            refund: updated
        });
    } catch (error) {
        console.error("Refund status query error:", error.message);
        return res.status(502).json({ message: "Could not submit refund status query." });
    }
};

// Checks the status of a pending payments #/api/payments/paymentId/reconcile
export const requestPaymentReconciliation = async (req, res) => {
    try {
        const paymentId = Number(req.params.paymentId);

        if (!Number.isInteger(paymentId) || paymentId <= 0) {
            return res.status(400).json({
                message: "Invalid payment ID"
            });
        }

        // Find the payment belonging to this user
        const payment = await prisma.payment.findFirst({
            where: {
                id: paymentId,
                userId: Number(req.user.id)
            }
        });

        if (!payment) {
            return res.status(404).json({
                message: "Payment not found. You're not the user who sent this stkpush!"
            });
        }

        if (!payment.checkoutRequestId) {
            return res.status(409).json({
                message: "Payment has no M-Pesa checkout request ID"
            });
        }

        if (payment.status !== "PENDING") {
            return res.status(409).json({
                message: "Only pending payments can be queried"
            });
        }

        // Ask Safaricom for the STK Push transaction status
        const result = await queryStkPush(
            payment.checkoutRequestId
        );

        return res.status(200).json({
            message: "Payment status query completed",
            paymentId: payment.id,
            providerResponse: result
        });

    } catch (error) {
        console.error("Payment reconciliation error:", error);

        return res.status(502).json({
            message: "Could not query payment status"
        });
    }
};


export const reconcilePayment = async (req, res) => {
  try {
    const paymentId = Number(req.params.paymentId);

    if (!Number.isInteger(paymentId) || paymentId <= 0) {
      return res.status(400).json({
        message: "Invalid payment ID.",
      });
    }

    // Users can only reconcile their own payments.
    const payment = await prisma.payment.findFirst({
      where: {
        id: paymentId,
        userId: req.user.id,
      },
    });

    if (!payment) {
      return res.status(404).json({
        message: "Payment not found.",
      });
    }

    const result = await reconcileStkPayment(payment.id);

    return res.status(200).json({
      message: "Payment reconciliation completed.",
      reconciliation: result,
    });
  } catch (error) {
    console.error("Payment reconciliation error:", error);

    return res.status(500).json({
      message: "Unable to reconcile payment.",
      error: error.message,
    });
  }
};



export const reversalStatusResultCallback = async (req, res) => {
    if (!verifyCallbackToken(req)) return res.status(403).json({ ResultCode: 1, ResultDesc: "Forbidden" });

    try {
        const result = req.body?.Result || req.body?.result;
        if (!result?.OriginatorConversationID) {
            return res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid transaction-status callback" });
        }

        const refund = await prisma.refund.findFirst({
            where: { statusQueryOriginatorConversationId: result.OriginatorConversationID }
        });
        if (!refund) {
            console.error("Unmatched refund status callback:", result);
            return res.status(200).json({ ResultCode: 0, ResultDesc: "Acknowledged" });
        }
        if (["SUCCESS", "FAILED"].includes(refund.status)) {
            return res.status(200).json({ ResultCode: 0, ResultDesc: "Already processed" });
        }

        const parameters = result.ResultParameters?.ResultParameter || [];
        const params = Object.fromEntries(parameters.map(item => [item.Key, item.Value]));
        const transactionStatus = String(params.TransactionStatus || params.Transaction_Status || "").toLowerCase();

        let status = refund.status;
        if (["reversed", "reversal successful", "success"].includes(transactionStatus)) status = "SUCCESS";
        if (["failed", "cancelled", "reversal failed"].includes(transactionStatus)) status = "FAILED";

        await prisma.$transaction(async (tx) => {
            await tx.refund.update({
                where: { id: refund.id },
                data: {
                    status,
                    statusQueryResult: result,
                    resultDescription: String(result.ResultDesc || transactionStatus || "Transaction status received")
                }
            });

            if (status === "SUCCESS") {
                const totals = await tx.refund.aggregate({
                    where: { paymentId: refund.paymentId, status: "SUCCESS" },
                    _sum: { amount: true }
                });
                const payment = await tx.payment.findUnique({ where: { id: refund.paymentId } });
                if (payment && Number(totals._sum.amount || 0) >= Number(payment.amount)) {
                    await tx.payment.update({ where: { id: payment.id }, data: { status: "REVERSED" } });
                }
            }
        });

        return res.status(200).json({ ResultCode: 0, ResultDesc: "Accepted" });
    } catch (error) {
        console.error("Refund status callback error:", error);
        return res.status(500).json({ ResultCode: 1, ResultDesc: "Callback processing failed" });
    }
};

export const reversalStatusTimeoutCallback = async (req, res) => {
    if (!verifyCallbackToken(req)) return res.status(403).json({ ResultCode: 1, ResultDesc: "Forbidden" });
    console.warn("Safaricom refund status query timed out:", req.body);
    return res.status(200).json({ ResultCode: 0, ResultDesc: "Timeout recorded; refund remains under review" });
};

export const reversalTimeoutCallback = async (req, res) => {
    if (!verifyCallbackToken(req)) return res.status(403).json({ ResultCode: 1, ResultDesc: "Forbidden" });
    console.warn("Safaricom reversal timeout callback:", req.body);
    // A timeout is not proof that a reversal failed. Leave the refund PROCESSING for reconciliation.
    return res.status(200).json({ ResultCode: 0, ResultDesc: "Timeout recorded; reconciliation required" });
};
