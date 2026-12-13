import "dotenv/config";
import { getMpesaAccessToken } from "./mpesaAuthService.js";
import { getCallbackUrl } from "./mpesaCommon.js";
import { getMpesaSecurityCredential } from "./mpesaSecurityCredential.js";

export const requestTransactionStatus = async ({ originalConversationId }) => {
    const baseUrl = process.env.MPESA_BASE_URL;
    const shortcode = process.env.MPESA_SHORTCODE;
    const initiator = process.env.MPESA_INITIATOR_NAME;
    if (!baseUrl || !shortcode || !initiator || !originalConversationId) {
        throw new Error("Missing transaction-status configuration or original conversation ID");
    }

    const token = await getMpesaAccessToken();
    const payload = {
        Initiator: initiator,
        SecurityCredential: getMpesaSecurityCredential(),
        CommandID: "TransactionStatusQuery",
        OriginalConversationID: originalConversationId,
        PartyA: shortcode,
        IdentifierType: process.env.MPESA_RECEIVER_IDENTIFIER_TYPE || "4",
        ResultURL: getCallbackUrl("/api/payments/reversal/status/result"),
        QueueTimeOutURL: getCallbackUrl("/api/payments/reversal/status/timeout"),
        Remarks: "Refund reconciliation",
        Occasion: "Refund status check"
    };

    const response = await fetch(`${baseUrl}/mpesa/transactionstatus/v1/query`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.OriginatorConversationID) {
        const error = new Error(data.errorMessage || data.error || "Safaricom did not accept transaction-status query");
        error.darajaResponse = data;
        error.definitive = true;
        throw error;
    }
    return data;
};
