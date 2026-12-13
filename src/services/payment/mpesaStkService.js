import "dotenv/config";
import { getMpesaAccessToken } from "./mpesaAuthService.js";
import { getTimestamp, getStkPassword, getCallbackUrl } from "./mpesaCommon.js";

const darajaRequest = async (url, payload) => {
    let token;
    try {
        token = await getMpesaAccessToken();
    } catch (error) {
        // OAuth failed before the STK request was sent.
        error.definitive = true;
        throw error;
    }

    let response;
    try {
        response = await fetch(url, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(25000)
        });
    } catch (error) {
        // The request may have reached Safaricom before the connection failed.
        throw error;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.errorMessage || data.error || "Daraja request failed");
        error.darajaResponse = data;
        error.definitive = true;
        throw error;
    }
    return data;
};

export const initiateStkPush = async ({ phoneNumber, amount, accountReference, transactionDesc }) => {
    const baseUrl = process.env.MPESA_BASE_URL;
    const shortcode = process.env.MPESA_SHORTCODE;
    const transactionType = process.env.MPESA_TRANSACTION_TYPE;
    const partyB = process.env.MPESA_PARTY_B || shortcode;

    if (!baseUrl || !shortcode || !transactionType) {
        const error = new Error("Missing MPESA_BASE_URL, MPESA_SHORTCODE or MPESA_TRANSACTION_TYPE");
        error.definitive = true;
        throw error;
    }

    const timestamp = getTimestamp();
    let password;
    try {
        password = getStkPassword(timestamp);
    } catch (error) {
        error.definitive = true;
        throw error;
    }
    let callbackUrl;
    try {
        callbackUrl = getCallbackUrl("/api/payments/callback");
    } catch (error) {
        error.definitive = true;
        throw error;
    }
    const payload = {
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: amount,
        PartyA: phoneNumber,
        PartyB: partyB,
        PhoneNumber: phoneNumber,
        CallBackURL: callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: transactionDesc
    };

    const data = await darajaRequest(
        `${baseUrl}/mpesa/stkpush/v1/processrequest`,
        payload
    );

    if (String(data.ResponseCode) !== "0" || !data.CheckoutRequestID) {
        const error = new Error(data.errorMessage || data.ResponseDescription || "Safaricom did not accept the STK Push request");
        error.darajaResponse = data;
        error.definitive = true;
        throw error;
    }

    return data;
};

export const queryStkPush = async (checkoutRequestId) => {
    const baseUrl = process.env.MPESA_BASE_URL;
    const shortcode = process.env.MPESA_SHORTCODE;
    if (!baseUrl || !shortcode) throw new Error("Missing M-Pesa STK query configuration");

    const timestamp = getTimestamp();
    const payload = {
        BusinessShortCode: shortcode,
        Password: getStkPassword(timestamp),
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId
    };

    return darajaRequest(`${baseUrl}/mpesa/stkpushquery/v1/query`, payload);
};
