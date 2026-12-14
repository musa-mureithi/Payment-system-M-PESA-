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
|   |   |-- index.js              # Mounts auth and payment routes under /api
|   |   |-- paymentRoutes.js      # Payment, callback, and refund routes
|   |-- controllers/
|   |   |-- authController.js     # Registration, login, and profile workflows
|   |   |-- paymentController.js  # Payment, callback, refund, and reconciliation workflows
|   |-- services/payment/
|       |-- mpesaAuthService.js
|       |-- mpesaCommon.js
|       |-- mpesaStkService.js
|       |-- mpesaReversalService.js
|       |-- mpesaTransactionStatusService.js
|       |-- mpesaSecurityCredential.js
|       |-- paymentReconciliationService.js
|-- prisma/
|   |-- schema.prisma
|   |-- migrations/
|-- package.json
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

Create `.env` in the project root and add the variables listed below. Do not commit `.env`, private keys, certificates, or generated security credentials.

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
| `JWT_SECRET` | Yes | Secret used to sign and verify authentication JWTs |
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

### Authentication

```text
POST /api/auth/register
POST /api/auth/login
GET  /api/auth/profile/:id
PUT  /api/auth/update/:id
POST /api/auth/logout
```

Protected payment and profile routes require:

```http
Authorization: Bearer <JWT>
```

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
GET /api/payments/:paymentId
Authorization: Bearer <JWT>
```

The returned payment includes callback result information, the M-Pesa receipt number when available, refund records, and reconciliation fields.

### Refund a Successful Payment

```http
POST /api/payments/:paymentId/refund
Idempotency-Key: 8-to-128-character-unique-value
Authorization: Bearer <JWT>
Content-Type: application/json
```

```json
{
  "amount": 50
}
```

Refunds can only be requested for successful payments containing an M-Pesa receipt number. The refund amount cannot exceed the payment amount minus prior reserved, successful, pending, or processing refunds.

### Payment Reconciliation

An authenticated request for an individual pending payment can query the Daraja STK Push status API:

```http
POST /api/payments/:paymentId/reconcile
Authorization: Bearer <JWT>
```

The reconciliation service compares the provider's final STK result with the local payment status:

| M-Pesa result | Local status | Reconciliation result |
|---|---|---|
| Success | Success and M-Pesa receipt exists | `MATCHED` |
| Success | Pending | `INVESTIGATING`; manual receipt/callback confirmation is required |
| Success | Failed/cancelled/expired or reversed | `DISCREPANCY` |
| Cancelled/expired/failed | Pending | Local status updated and reconciliation `RESOLVED` |
| Cancelled/expired/failed | Same local status | `MATCHED` |
| Cancelled/expired/failed | Different local status | `DISCREPANCY` |

Each attempt is recorded in `PaymentReconciliation`. The payment record is updated with `reconciliationStatus`, `reconciledAt`, and `reconciliationNote`.

Important limitations:

- The STK query identifies a transaction by `CheckoutRequestID`.
- A successful STK query result does not return the same callback metadata as the original STK callback.
- The system therefore does not set a missing M-Pesa receipt from an STK query alone.
- The implementation does not import or reconcile against an M-Pesa statement or full transaction list.
- Batch reconciliation is available in `paymentReconciliationService.js`, subject to a 30-minute cooldown per payment, but it is not automatically scheduled.

### Refund Reconciliation

When a refund remains `PROCESSING`, a transaction-status query can be submitted:

```http
POST /api/payments/refunds/:refundId/reconcile
Authorization: Bearer <JWT>
```

The query:

- Uses the refund's original reversal `conversationId`.
- Records the status-query originator conversation ID.
- Enforces a 30-minute cooldown between status-query requests.
- Leaves the refund `PROCESSING` until Safaricom sends a status callback.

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

### Database Reconciliation Data

The Prisma models retain the following reconciliation state:

**Payment**

- `reconciliationStatus`: `PENDING`, `MATCHED`, `DISCREPANCY`, `INVESTIGATING`, or `RESOLVED`
- `reconciledAt`: time of the latest reconciliation outcome
- `reconciliationNote`: human-readable explanation
- `reconciliations`: history of provider comparisons in `PaymentReconciliation`

**PaymentReconciliation**

- Stores local amount/status and provider status/reference.
- Stores a discrepancy description and check time.
- Links every reconciliation attempt to a local payment.

**Refund**

- `conversationId` and `originatorConversationId` identify the reversal transaction.
- `statusQueryRequestedAt` controls the status-query cooldown.
- `statusQueryOriginatorConversationId` identifies a transaction-status callback.
- `statusQueryResult` stores the raw Safaricom status callback.
- `resultCode` and `resultReceivedAt` record reversal callback outcomes.

These fields avoid overwriting provider transaction identifiers with local database IDs.

## Idempotency

The API protects retries in two ways:

- Payment and refund requests use the `Idempotency-Key` header.
- `purchaseReference` prevents duplicate active STK Push attempts for the same purchase.

If an identical request is retried, the existing database record is returned. A conflicting reuse of an idempotency key returns HTTP `409`.

## Callback Security

Callback URLs contain `MPESA_CALLBACK_TOKEN`. The callback handlers compare this token against the `token` query parameter using a timing-safe comparison.

Use HTTPS in production and keep `MPESA_CALLBACK_TOKEN` secret.

## Known Implementation Notes

Before production use, verify the following:

1. Payment, refund, reconciliation, and profile endpoints require a valid bearer token. Their database records are associated with `User.id`.
2. Run `npx prisma validate`, generate the Prisma client, and apply migrations before starting the API.
3. Migration 2 contains the payment reconciliation fields and the base refund conversation fields, but the schema now also defines:
   - `Refund.statusQueryOriginatorConversationId`
   - `Refund.resultCode`
   - `Refund.resultReceivedAt`
   
   Generate and apply a migration for these refund fields before calling reversal or refund-status reconciliation workflows.
4. `MPESA_CALLBACK_BASE_URL` must be a complete HTTP or HTTPS URL.
5. Reversal workflows require the initiator name and a valid security credential. Keep certificates and encrypted credentials outside source control.
6. The individual payment reconciliation route should remain behind authentication and should only reconcile a payment owned by the authenticated user.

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
