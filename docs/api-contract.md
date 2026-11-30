# Invoice and receipt API contract

The local Express server defaults to `http://127.0.0.1:3000/api`. Send JSON
requests with `Content-Type: application/json`. Monetary amounts use integer
cents. Member 2 owns invoice and conversion endpoints. Member 3 owns
[payments and receipts](#payments-and-receipts).

## Who can call what

asterisk\* employees sign in; clients never do. A client receives an email with
a link to their invoice and pays from that page.

| Endpoint | Access |
| --- | --- |
| `POST /api/invoices`, `GET /api/invoices` (list and search), `POST /api/invoices/:id/send-payment-link` | Signed-in staff only. Otherwise HTTP 401 `AUTH_REQUIRED` |
| `GET /api/invoices/:id`, `/conversion`, `POST /checkout`, `GET /receipt` | Anyone with the invoice link. The ID is a random UUID, so it acts as the client's secret link |
| `/api/auth/*`, `/api/health`, `/api/webhooks/stripe` | Public |

## Staff sign-in

`POST /api/auth/login` with `{"email":"…","password":"…"}` returns HTTP 200 and
`{"user":{"email":"…","displayName":"…"}}`, and sets the session cookie `sid`
(HttpOnly, SameSite=Lax, Secure in production, 8 hours). Email matching ignores
case and surrounding spaces. Errors: 400 `INVALID_LOGIN_REQUEST` for a missing,
non-string, too long or extra field; 401 `INVALID_CREDENTIALS` for a wrong
email or password (the same answer for both); 429 `TOO_MANY_ATTEMPTS` with a
`Retry-After` header after 5 failures for one account, or 20 from one address,
within 15 minutes.

`GET /api/auth/me` returns HTTP 200 with the signed-in user, or 401
`AUTH_REQUIRED`. `POST /api/auth/logout` ends the session on the server and
clears the cookie with HTTP 204. Auth responses send `Cache-Control: no-store`.

The browser sends the cookie automatically with same-origin requests, so the
frontend needs no token handling. Demo accounts are created at startup from
`DEMO_USER_PASSWORD`; see the [backend setup](../backend/README.md#setup).

## Create an invoice

`POST /api/invoices` (staff only)

```json
{
  "customerName": "Main Street Florist",
  "customerEmail": "accounts@mainstreetflorist.test",
  "taxRateBps": 500,
  "items": [
    { "description": "Landing page design", "quantity": 1, "unitPriceCents": 120000 }
  ]
}
```

The app invoices for one business, the studio that owns the Stripe account.
The server sets `sellerName` from its `SELLER_NAME` setting (default
`asterisk*`), so sending `sellerName` is a validation error. `customerName` (the
client) must contain 1–200 characters after trimming. `customerEmail` is
required: a trimmed address of at most 254 characters with one `@`, a dotted
domain and no spaces or control characters. Supply 1–100 items
with a trimmed description of 1–500 characters, an integer quantity from 1
through 1,000,000 and a nonnegative safe integer price. `currency` is optional
and defaults to `CAD`, the only accepted value. `taxRateBps` is required and
accepts 0 or 500. Extra fields at either level produce a validation error.

The server adds line amounts, rounds tax half up once on the subtotal, and
checks every monetary result fits a JavaScript safe integer. A zero-total
invoice is valid. For the example above the subtotal is 120000 cents, tax is
6000 cents and the total is 126000 cents.

Success returns HTTP 201, a `Location` header pointing to the detail endpoint
and the full unpaid invoice. See [complete response examples](sample-invoice.json).
The server assigns invoice numbers in sequence: `INV-0001`, `INV-0002`, and so
on. Treat IDs and invoice numbers as opaque strings. Timestamps are UTC ISO strings.

## Read and search

`GET /api/invoices/:id` returns HTTP 200 with the full invoice and ordered
items. `status`, `updatedAt` and `paidAt` reflect the stored payment state.
`receiptUrl` is null while unpaid and is `/api/invoices/:id/receipt` when paid.
`customerEmail` is the client's address (null for invoices created before
schema v2) and `paymentLinkSentAt` is when the payment link was last emailed,
or null.

`GET /api/invoices?q=florist&limit=50&offset=0` (staff only) returns HTTP 200 and an array
of invoice summaries with the same fields as detail except for `items`. The
default limit is 50, the maximum is 100 and the default offset is 0. Results
are newest first, breaking ties by descending ID. The optional trimmed `q`
matches a literal substring in the invoice number, seller name, customer
name or customer email using SQLite's ASCII case folding. An empty result is `[]`.

## Email the payment link

`POST /api/invoices/:id/send-payment-link` (staff only) takes no body. It
emails the client at `customerEmail` a link to `APP_BASE_URL/invoices/:id`,
where they can pay by card without signing in, records `paymentLinkSentAt` and
returns HTTP 200 with the updated invoice plus `emailPreviewUrl`. Sending
again is allowed and updates the time. The link's origin always comes from `APP_BASE_URL`, never from the
request's `Host` header.

| HTTP | Code | Meaning |
| --- | --- | --- |
| 409 | `INVOICE_ALREADY_PAID` | Paid invoices are never emailed for payment |
| 422 | `CLIENT_EMAIL_MISSING` | The invoice predates client emails |
| 502 | `EMAIL_SEND_FAILED` | The mail server refused, timed out or could not be reached; details stay in the server log |

Without `SMTP_HOST`, the server sends through a throwaway Ethereal test
mailbox, and `emailPreviewUrl` is an `https://ethereal.email/message/…` link
that shows the email as the client received it. With `SMTP_HOST` set, email is
delivered normally and `emailPreviewUrl` is null. The preview link is returned
only to staff in this response; it is not stored or shown to clients.

## Estimate the total in USD

`GET /api/invoices/:id/conversion?currency=USD` returns HTTP 200 with a dated
display estimate. USD is the default and the only supported target. For an
illustrative rate of 1.2500 CAD per USD, the response for the example above is

```json
{
  "invoiceId": "inv_demo_001",
  "currency": "CAD",
  "totalCents": 126000,
  "estimatedCurrency": "USD",
  "estimatedTotalCents": 100800,
  "cadPerUsd": "1.2500",
  "rateDate": "2026-11-09",
  "source": "Bank of Canada"
}
```

The server divides CAD cents by the published `FXUSDCAD` rate and rounds half
up to the nearest USD cent. Display “Estimated USD equivalent — charged in CAD.”
If the rate service is unavailable, the UI can continue with the stored CAD
invoice. [Bank of Canada daily exchange rates](https://www.bankofcanada.ca/rates/exchange/daily-exchange-rates/)

## Errors

Errors use `{"error":{"code":"…","message":"…"}}`. Invalid invoice input also
includes a `field`, for example `items[0].quantity`.

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_INVOICE` | Invalid or unexpected invoice field, or a calculated amount exceeds the safe range |
| 400 | `INVALID_QUERY` | Unsupported conversion currency or invalid list parameters |
| 400 / 413 | `INVALID_JSON` / `BODY_TOO_LARGE` | Malformed JSON or request exceeds the server body limit |
| 401 | `AUTH_REQUIRED` | A staff-only endpoint was called without a valid session |
| 404 | `INVOICE_NOT_FOUND` | No invoice with that ID |
| 422 | `ESTIMATE_OUT_OF_RANGE` | Converted USD amount exceeds the safe integer range |
| 503 | `RATE_UNAVAILABLE` | Bank of Canada returned no usable rate or the request timed out |

## Payments and receipts

Member 3 owns these endpoints. Payments use Stripe test mode and always charge
the stored CAD total. The browser return URL never marks an invoice paid; only a
verified Stripe webhook does.

### Start checkout

`POST /api/invoices/:id/checkout` takes no request body. Any amount the client
sends is ignored. A new Stripe Checkout Session returns HTTP 201. If the
invoice already has an open session, the same session returns HTTP 200.

```json
{
  "invoiceId": "inv_demo_001",
  "status": "unpaid",
  "checkoutSessionId": "cs_test_a1B2c3",
  "checkoutUrl": "https://checkout.stripe.com/c/pay/cs_test_a1B2c3",
  "currency": "CAD",
  "amountCents": 126000,
  "expiresAt": "2026-11-19T18:00:00.000Z"
}
```

Send the browser to `checkoutUrl`. Afterwards Stripe redirects to the
configured success or cancel URL, by default
`http://localhost:5173/invoices/:id?checkout=success` or `?checkout=cancelled`.
On return, refetch `GET /api/invoices/:id`. If it is still `unpaid` after a
success redirect, show a pending state and refetch after a short delay.

### Stripe webhook

`POST /api/webhooks/stripe` is called by Stripe, not the UI. It verifies the
`Stripe-Signature` header against the raw body, then checks the invoice ID,
payment mode, currency `cad` and the stored amount before marking the invoice
paid. Handled event types are `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
and `checkout.session.expired`. Success returns HTTP 200 with
`{"received":true,"result":"paid"}`. Other results are `already_paid`,
`unchanged`, `duplicate` and `ignored`. Repeated deliveries are safe. Failed or
expired payments leave an unpaid invoice unpaid.

### Download a receipt

`GET /api/invoices/:id/receipt` returns HTTP 200 with `application/pdf` and
`Content-Disposition: attachment; filename="receipt-<invoiceNumber>.pdf"`.
The PDF lists the seller, customer, invoice number, payment date in UTC, each
item with quantity, unit price and amount, the subtotal, tax and CAD total.
Use the `receiptUrl` from invoice detail; it is null until the invoice is paid.
Apply appropriate invoice access controls before exposing this demo beyond a
controlled environment.

### Payment errors

| HTTP | Code | Meaning |
| --- | --- | --- |
| 404 | `INVOICE_NOT_FOUND` | No invoice with that ID (checkout, receipt or webhook) |
| 409 | `INVOICE_ALREADY_PAID` | Checkout requested for a paid invoice |
| 409 | `PAYMENT_PENDING` | Stripe completed the previous session; the webhook has not confirmed it yet |
| 409 | `INVOICE_NOT_PAID` | Receipt requested before payment was confirmed |
| 422 | `CHECKOUT_AMOUNT_UNSUPPORTED` | Total is below $0.50 (including zero) or above $999,999.99 CAD |
| 502 | `PAYMENT_PROVIDER_ERROR` | Stripe rejected or failed the checkout request |
| 503 | `PAYMENTS_UNAVAILABLE` | Stripe keys are not configured on the server |
| 400 | `INVALID_SIGNATURE` / `INVALID_EVENT` | Webhook only: bad signature, or an event without a consistent invoice ID |
| 422 | `PAYMENT_MISMATCH` | Webhook only: paid amount, currency or mode differs from the invoice |
