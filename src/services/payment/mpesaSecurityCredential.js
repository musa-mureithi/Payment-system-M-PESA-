import "dotenv/config";
import fs from "node:fs";
import crypto from "node:crypto";

export const getMpesaSecurityCredential = () => {
    if (process.env.MPESA_SECURITY_CREDENTIAL) {
        return process.env.MPESA_SECURITY_CREDENTIAL;
    }

    const password = process.env.MPESA_INITIATOR_PASSWORD;
    const certificatePath = process.env.MPESA_CERTIFICATE_PATH;
    if (!password || !certificatePath) {
        throw new Error("Set MPESA_SECURITY_CREDENTIAL or provide MPESA_INITIATOR_PASSWORD and MPESA_CERTIFICATE_PATH");
    }

    const certificate = fs.readFileSync(certificatePath);
    return crypto.publicEncrypt(
        { key: certificate, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(password)
    ).toString("base64");
};
