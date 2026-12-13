# M-Pesa Payment API

Node.js and Express API for initiating Safaricom M-Pesa STK Push payments, handling M-Pesa callbacks, recording refunds, and requesting reversal or transaction-status reconciliation.

## Technology

- Node.js ES modules
- Express 5
- PostgreSQL
- Prisma ORM
- Safaricom Daraja M-Pesa APIs
- `fetch` with request timeouts

## Project Structure

```text
.
|-- server.js                     # Express entry point
|-- src/
|   |-- config/db.js              # Prisma and PostgreSQL adapter
|   |-- routes/
|   |   |-- index.js              # Mounts payment routes under /api
|   |   |-- paymentRoutes.js      # Payment, callback, and refund routes
|   |-- controllers/
|   |   |-- paymentController.js  # Request validation and database workflows
|   |-- services/payment/
|       |-- mpesaAuthService.js
|       |-- mpesaCommon.js
|       |-- mpesaStkService.js
|       |-- mpesaReversalService.js
|       |-- mpesaTransactionStatusService.js
|       |-- mpesaSecurityCredential.js
|-- prisma/
|   |-- schema.prisma
|   |-- migrations/
|-- package.json
|-- .env.example
```

## Requirements

- Node.js 18 or newer
- PostgreSQL
- Safaricom Daraja consumer credentials
- A publicly accessible HTTPS callback base URL for Safaricom callbacks
- An M-Pesa production or sandbox business shortcode and passkey

## Installation

```powershell
npm install
```

Create the environment file:

```powershell
Copy-Item .env.example .env
```

Update `.env` with real credentials. Do not commit `.env` or certificates.

Generate and apply the Prisma database schema:

```powershell
npx prisma generate
npx prisma migrate dev
```

For an existing deployed database, use:

```powershell
npx prisma migrate deploy
```

Start the API:

```powershell
npm start
```

The default server URL is `http://localhost:3000`.

## Environment Variables

| Variable | Required | Purpose |
|---|---:|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `PORT` | No | HTTP port; defaults to `3000` |
| `CUSTOMER_KEY` | Yes | Safaricom Daraja consumer key |
| `CUSTOMER_SECRET` | Yes | Safaricom Daraja consumer secret |
| `MPESA_BASE_URL` | Yes | Daraja API base URL |
| `MPESA_SHORTCODE` | Yes | M-Pesa business shortcode |
| `MPESA_PASSKEY` | STK Push | M-Pesa Lipa Na M-Pesa passkey |
| `MPESA_TRANSACTION_TYPE` | STK Push | Usually `CustomerPayBillOnline` or `CustomerBuyGoodsOnline` |
| `MPESA_PARTY_B` | No | STK Push receiver; defaults to `MPESA_SHORTCODE` |
| `MPESA_CALLBACK_BASE_URL` | Yes | Public base URL used in Safaricom callback URLs |
| `MPESA_CALLBACK_TOKEN` | Yes | Secret query-string token used to validate callbacks |
| `MPESA_INITIATOR_NAME` | Reversals | Daraja initiator account name |
| `MPESA_SECURITY_CREDENTIAL` | Reversals | Pre-generated encrypted initiator credential |
| `MPESA_INITIATOR_PASSWORD` | Reversals | Initiator password used with a certificate |
| `MPESA_CERTIFICATE_PATH` | Reversals | Path to the Safaricom public certificate |
| `MPESA_RECEIVER_IDENTIFIER_TYPE` | No | Transaction-status party identifier type; defaults to `4` |

Example Daraja URLs:

```text
Sandbox: https://sandbox.safaricom.co.ke
Production: https://api.safaricom.co.ke
```

## API Base URL

All payment endpoints are mounted at:

```text
/api/payments
```

## Payment Flow

1. The client submits phone number, amount, and purchase reference.
2. The API validates the request and `Idempotency-Key` header.
3. A database payment and idempotency record are created.
4. Daraja receives an STK Push request.
5. Safaricom calls the callback URL.
6. The callback updates the payment status and M-Pesa receipt details.
7. The client queries or records the payment with its database ID.

## Endpoints

### Initiate STK Push

```http
POST /api/payments/stkpush
Idempotency-Key: 8-to-128-character-unique-value
Content-Type: application/json
```

```json
{
  "phoneNumber": "0712345678",
  "amount": 100,
  "purchaseReference": "ORDER-2026-001"
}
```

Phone numbers may be supplied in Kenyan formats such as `0712345678`, `254712345678`, or `712345678`.

- Amount must be a whole number from `1` through `250000`.
- `purchaseReference` must contain 8–100 characters.
- Reuse the same idempotency key only for retrying the same payment.
- Reuse a different idempotency key for a new payment.

Example success response:

```json
{
  "success": true,
  "payment": {
    "id": 1,
    "amount": "100",
    "status": "PENDING",
    "checkoutRequestId": "ws_CO_example"
  }
}
```

### STK Push Callback

```http
POST /api/payments/callback?token=<MPESA_CALLBACK_TOKEN>
Content-Type: application/json
```

This endpoint is called by Safaricom. Successful callbacks set the payment to `SUCCESS`; failed callbacks set it to `FAILED`, `CANCELLED`, or `EXPIRED` according to the Daraja result code.

Callback response:

```json
{
  "ResultCode": 0,
  "ResultDesc": "Accepted"
}
```

### Get a Payment

```http
GET /api/payments/id
```

The controller is designed to read an ID from `req.params.id`, so this route should be updated to `GET /api/payments/:id` before using it as a functional payment lookup.

### Refund a Successful Payment

```http
POST /api/payments/:paymentId/refund
Idempotency-Key: 8-to-128-character-unique-value
Content-Type: application/json
```

```json
{
  "amount": 50
}
```

Refunds can only be requested for successful payments containing an M-Pesa receipt number. The refund amount cannot exceed the payment amount minus prior reserved, successful, pending, or processing refunds.

### Reconciliation

When a refund remains `PROCESSING`, a transaction-status query can be submitted:

```http
POST /api/payments/refunds/:refundId/reconcile
```

Safaricom status callbacks should arrive at:

```text
/api/payments/reversal/status/result?token=<MPESA_CALLBACK_TOKEN>
/api/payments/reversal/status/timeout?token=<MPESA_CALLBACK_TOKEN>
```

The remaining reversal callback routes are:

```text
POST /api/payments/reversal/result?token=<MPESA_CALLBACK_TOKEN>
POST /api/payments/reversal/timeout?token=<MPESA_CALLBACK_TOKEN>
```

## Idempotency

The API protects retries in two ways:

- Payment and refund requests use the `Idempotency-Key` header.
- `purchaseReference` prevents duplicate active STK Push attempts for the same purchase.

If an identical request is retried, the existing database record is returned. A conflicting reuse of an idempotency key returns HTTP `409`.

## Callback Security

Callback URLs contain `MPESA_CALLBACK_TOKEN`. The callback handlers compare this token against the `token` query parameter using a timing-safe comparison.

Use HTTPS in production and keep `MPESA_CALLBACK_TOKEN` secret.

## Known Implementation Notes

Before production use, verify and align the following areas:

1. The payment lookup route is currently `/id`, while the controller expects `/:id`.
2. Payment and refund endpoints require a valid bearer token; their database records are associated with `User.id`.
3. Run Prisma validation and apply migrations before database use.
4. The callback builder accepts `MPESA_CALLBACK_BASE_URL` and temporarily also supports the misspelled `MPESA_CALLABACK_BASE_URL`.
5. The security-credential service should return the variable named `MPESA_SECURITY_CREDENTIAL`.
6. The callback URL builder and M-Pesa security-credential implementation should be reviewed for typos before deploying reversal workflows.

## Troubleshooting

### No M-Pesa callback data received

Safaricom can only send a callback to a public HTTPS URL. If it returns to a tunnel:

1. Start the local API on port `3000`.
2. Start a public tunnel that forwards to `http://localhost:3000`.
3. Copy the generated HTTPS URL into `MPESA_CALLBACK_BASE_URL`.
4. Restart the Node.js server.
5. Submit a new STK Push request.

Example Cloudflare quick tunnel:

```powershell
cloudflared tunnel --url http://localhost:3000
```

The callback URL is generated as:

```text
<MPESA_CALLBACK_BASE_URL>/api/payments/callback?token=<MPESA_CALLBACK_TOKEN>
```

Use a new tunnel URL whenever the tunnel session creates a new hostname.

Callback logging distinguishes delivery and validation failures:

- No callback log means Safaricom did not reach the public server URL.
- `403 Forbidden` means `MPESA_CALLBACK_TOKEN` does not match the `token` query parameter.
- `400 Invalid callback payload` means the server received a request but could not find `Body.stkCallback`.
- `500 Callback processing failed` means callback processing or database work failed.

You can test the public route by sending a request through the tunnel:

```powershell
curl.exe -X POST "https://your-tunnel.trycloudflare.com/api/payments/callback?token=your-token" -H "Content-Type: application/json" -d "{\"test\":true}"
```

Expected server behavior for test JSON is `400 Invalid callback payload`, with a callback log. A `403` response indicates a token mismatch.

### `ERR_INVALID_MODULE_SPECIFIER`

ES module imports must contain `./` or `../`. JavaScript files in ESM mode also require the `.js` extension.

### `ERR_MODULE_NOT_FOUND`

Run the entry point from the project root:

```powershell
node server.js
```

The server entry must use:

```js
import apiRouter from "./src/routes/index.js";
```

### Missing Daraja configuration

Check that `CUSTOMER_KEY`, `CUSTOMER_SECRET`, `MPESA_BASE_URL`, `MPESA_SHORTCODE`, and the relevant passkey or initiator variables are set.

### Callback returns `403`

Confirm the callback URL includes the same token as `MPESA_CALLBACK_TOKEN`, for example:

```text
https://public-host.example/api/payments/callback?token=your-secret-token
```

### Prisma database errors

Check `DATABASE_URL`, run `npx prisma generate`, and apply migrations:

```powershell
npx prisma migrate deploy
```
