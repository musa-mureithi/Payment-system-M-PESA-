import "dotenv/config";

export const getMpesaAccessToken = async () => {
    const consumerKey = process.env.CUSTOMER_KEY;
    const consumerSecret = process.env.CUSTOMER_SECRET;
    const baseUrl = process.env.MPESA_BASE_URL;

    if (!consumerKey || !consumerSecret || !baseUrl) {
        throw new Error("Missing CUSTOMER_KEY, CUSTOMER_SECRET or MPESA_BASE_URL");
    }

    const credentials = Buffer
        .from(`${consumerKey}:${consumerSecret}`)
        .toString("base64");

    const response = await fetch(
        `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
        {
            method: "GET",
            headers: { Authorization: `Basic ${credentials}` },
            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok || !data.access_token) {
        throw new Error(data.errorMessage || data.error_description || "Failed to generate M-Pesa access token");
    }

    return data.access_token;
};
