import "dotenv/config";
import { getMpesaAccessToken } from "./mpesaAuthService.js";
import { getCallbackUrl } from "./mpesaCommon.js";
import { getMpesaSecurityCredential } from "./mpesaSecurityCredential.js";

export const requestMpesaReversal = async ({ transactionId, amount, occasion }) => {
    const baseUrl = process.env.MPESA_BASE_URL;
    const shortcode = process.env.MPESA_SHORTCODE;
    const initiator = process.env.MPESA_INITIATOR_NAME;
    if (!baseUrl || !shortcode || !initiator) {
        const error = new Error("Missing MPESA_BASE_URL, MPESA_SHORTCODE or MPESA_INITIATOR_NAME");
        error.definitive = true;
        throw error;
    }

    let token;
    let securityCredential;
    let resultUrl;
    let timeoutUrl;
    try {
        token = await getMpesaAccessToken();
        securityCredential = getMpesaSecurityCredential();
        resultUrl = getCallbackUrl("/api/payments/reversal/result");
        timeoutUrl = getCallbackUrl("/api/payments/reversal/timeout");
    } catch (error) {
        // No reversal request has been sent yet.
        error.definitive = true;
        throw error;
    }

    const payload = {
        Initiator: initiator,
        SecurityCredential: securityCredential,
        CommandID: "TransactionReversal",
        TransactionID: transactionId,
        Amount: Number(amount),
        ReceiverParty: shortcode,
        RecieverIdentifierType: "4",
        ResultURL: resultUrl,
        QueueTimeOutURL: timeoutUrl,
        Remarks: "Customer payment refund",
        Occasion: occasion || "Refund"
    };

    let response;
    try {
        response = await fetch(`${baseUrl}/mpesa/reversal/v1/request`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(25000)
        });
    } catch (error) {
        // Request outcome is unknown; Safaricom may have received it.
        throw error;
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.OriginatorConversationID) {
        const error = new Error(data.errorMessage || data.error || "Safaricom did not accept the reversal request");
        error.darajaResponse = data;
        error.definitive = true;
        throw error;
    }
    return data;
};
