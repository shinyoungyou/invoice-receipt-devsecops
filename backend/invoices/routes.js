import { Router } from 'express';
import { createInvoice, getInvoice, listInvoices, markPaymentLinkSent } from './repository.js';
import { estimateUsdCents } from '../exchange-rates/usd.js';
import { requireStaff } from '../auth/middleware.js';
import { buildPaymentLinkEmail, paymentLinkUrl } from '../email/payment-link.js';

const router = Router();

// Creating, listing and emailing invoices is for signed-in asterisk* staff.
// Reading one invoice, its USD estimate, checkout and receipt stay open to
// whoever holds its unguessable link, because that is how the client pays.
router.post('/', requireStaff, (req, res) => {
  const invoice = createInvoice(req.app.locals.db, req.body, { sellerName: req.app.locals.sellerName });
  res.location(`/api/invoices/${invoice.id}`).status(201).json(invoice);
});

function pageInteger(text, fallback) {
  if (text === undefined) return fallback;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return NaN;
  return Number(text);
}

router.get('/', requireStaff, (req, res) => {
  const { q = '', limit, offset } = req.query;
  const size = pageInteger(limit, 50);
  const start = pageInteger(offset, 0);
  const unknownKey = Object.keys(req.query).some(key => !['q', 'limit', 'offset'].includes(key));
  if (unknownKey || typeof q !== 'string' || !Number.isSafeInteger(size) || size < 1 ||
      size > 100 || !Number.isSafeInteger(start)) {
    return res.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Invalid invoice list parameters.' } });
  }
  res.json(listInvoices(req.app.locals.db, { q: q.trim(), limit: size, offset: start }));
});

router.param('id', (req, res, next, id) => {
  const invoice = getInvoice(req.app.locals.db, id);
  if (!invoice) {
    return res.status(404).json({ error: { code: 'INVOICE_NOT_FOUND', message: 'Invoice not found.' } });
  }
  res.locals.invoice = invoice;
  next();
});

router.get('/:id', (_req, res) => res.json(res.locals.invoice));

router.post('/:id/send-payment-link', requireStaff, async (req, res) => {
  const { db, mailer, appBaseUrl } = req.app.locals;
  const invoice = res.locals.invoice;
  const refuse = (status, code, message) => res.status(status).json({ error: { code, message } });
  if (invoice.status === 'paid') {
    return refuse(409, 'INVOICE_ALREADY_PAID', 'This invoice is already paid.');
  }
  if (!invoice.customerEmail) {
    return refuse(422, 'CLIENT_EMAIL_MISSING', 'This invoice has no client email address.');
  }
  let previewUrl;
  try {
    const result = await mailer.send(buildPaymentLinkEmail({ invoice, link: paymentLinkUrl(appBaseUrl, invoice.id) }));
    previewUrl = result?.previewUrl ?? null;
  } catch (error) {
    // SMTP errors can include server names or account details, so only a
    // generic message leaves the server.
    console.error(`Payment link email failed: ${error.code ?? error.name}`);
    return refuse(502, 'EMAIL_SEND_FAILED', 'The email could not be sent. Try again later.');
  }
  markPaymentLinkSent(db, invoice.id);
  // emailPreviewUrl is set only for Ethereal test emails, and only in this
  // staff response; it is not stored with the invoice.
  res.json({ ...getInvoice(db, invoice.id), emailPreviewUrl: previewUrl });
});

router.get('/:id/conversion', async (req, res) => {
  const { currency = 'USD' } = req.query;
  if (currency !== 'USD' || Object.keys(req.query).some(key => key !== 'currency')) {
    return res.status(400).json({ error: { code: 'INVALID_QUERY', message: 'The supported estimate currency is USD.' } });
  }
  let rate;
  try {
    rate = await req.app.locals.latestUsdRate();
  } catch {
    return res.status(503).json({ error: { code: 'RATE_UNAVAILABLE', message: 'USD estimate is unavailable.' } });
  }
  const invoice = res.locals.invoice;
  const estimatedTotalCents = estimateUsdCents(invoice.totalCents, rate.cadPerUsd);
  if (estimatedTotalCents === null) {
    return res.status(422).json({ error: { code: 'ESTIMATE_OUT_OF_RANGE', message: 'USD amount exceeds the safe integer range.' } });
  }
  res.json({
    invoiceId: invoice.id, currency: invoice.currency, totalCents: invoice.totalCents,
    estimatedCurrency: 'USD', estimatedTotalCents, ...rate, source: 'Bank of Canada'
  });
});

export default router;
