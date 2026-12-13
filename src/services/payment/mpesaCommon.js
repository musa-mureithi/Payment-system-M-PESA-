import "dotenv/config";
import crypto from "node:crypto";

export const getTimestamp = () => {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Nairobi",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
        hourCycle: "h23"
    }).formatToParts(new Date());

    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
};

export const getStkPassword = (timestamp) => {
    const shortcode = process.env.MPESA_SHORTCODE;
    const passkey = process.env.MPESA_PASSKEY;
    if (!shortcode || !passkey) throw new Error("Missing MPESA_SHORTCODE or MPESA_PASSKEY");
    return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString("base64");
};

export const getCallbackUrl = (path) => {
    const base = process.env.MPESA_CALLBACK_BASE_URL?.trim();
    const token = process.env.MPESA_CALLBACK_TOKEN;
    if (!base || !token) throw new Error("Missing MPESA_CALLBACK_BASE_URL or MPESA_CALLBACK_TOKEN");
    if (!/^https?:\/\//i.test(base)) throw new Error("MPESA_CALLBACK_BASE_URL must be a complete HTTP or HTTPS URL");
    return `${base.replace(/\/$/, "")}${path}?token=${encodeURIComponent(token)}`;
};

export const verifyCallbackToken = (req) => {
    const expected = process.env.MPESA_CALLBACK_TOKEN;
    const provided = req.query.token;
    if (typeof expected !== "string" || typeof provided !== "string") return false;
    const expectedBuffer = Buffer.from(expected);
    const providedBuffer = Buffer.from(provided);
    return expectedBuffer.length === providedBuffer.length &&
        crypto.timingSafeEqual(expectedBuffer, providedBuffer);
};
