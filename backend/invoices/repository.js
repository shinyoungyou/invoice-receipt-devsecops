import { randomUUID } from 'node:crypto';
import { validateInvoiceInput } from './validation.js';
import { calculateInvoiceTotals } from './totals.js';
import { DEFAULT_SELLER_NAME } from './seller.js';

const summaryColumns = `id, invoice_number AS invoiceNumber, seller_name AS sellerName,
  customer_name AS customerName, customer_email AS customerEmail, currency, status, subtotal_cents AS subtotalCents,
  tax_rate_bps AS taxRateBps, tax_cents AS taxCents, total_cents AS totalCents,
  created_at AS createdAt, updated_at AS updatedAt, paid_at AS paidAt,
  payment_link_sent_at AS paymentLinkSentAt`;

function withReceiptUrl(row) {
  const receiptUrl = row.status === 'paid' ? `/api/invoices/${encodeURIComponent(row.id)}/receipt` : null;
  return { ...row, receiptUrl };
}

export function getInvoice(db, id) {
  const row = db.prepare(`SELECT ${summaryColumns} FROM invoices WHERE id = ?`).get(id);
  if (!row) return null;
  const items = db.prepare(`SELECT description, quantity, unit_price_cents AS unitPriceCents,
    line_total_cents AS lineTotalCents FROM invoice_items WHERE invoice_id = ? ORDER BY id`).all(id);
  return { ...withReceiptUrl(row), items };
}

export function listInvoices(db, { q, limit, offset }) {
  const rows = db.prepare(`SELECT ${summaryColumns} FROM invoices
    WHERE instr(lower(invoice_number), lower(?)) > 0 OR instr(lower(seller_name), lower(?)) > 0
       OR instr(lower(customer_name), lower(?)) > 0 OR instr(lower(coalesce(customer_email, '')), lower(?)) > 0
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(q, q, q, q, limit, offset);
  return rows.map(withReceiptUrl);
}

// Next number in the INV-0001, INV-0002, ... sequence. Older databases may hold
// UUID-style numbers (INV-5489...-...), which are skipped because their suffix
// is not all digits. Must run inside the write transaction so two creates
// cannot take the same number; the UNIQUE column is the final guard.
function nextInvoiceNumber(db) {
  const { last } = db.prepare(`SELECT COALESCE(MAX(CAST(substr(invoice_number, 5) AS INTEGER)), 0) AS last
    FROM invoices
    WHERE invoice_number GLOB 'INV-[0-9]*' AND substr(invoice_number, 5) NOT GLOB '*[^0-9]*'`).get();
  return `INV-${String(last + 1).padStart(4, '0')}`;
}

export function createInvoice(db, body, { sellerName = DEFAULT_SELLER_NAME } = {}) {
  const input = validateInvoiceInput(body);
  const totals = calculateInvoiceTotals(input.items, input.taxRateBps);
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  let invoiceNumber;
  db.exec('BEGIN IMMEDIATE');
  try {
    invoiceNumber = nextInvoiceNumber(db);
    db.prepare(`INSERT INTO invoices (
      id, invoice_number, seller_name, customer_name, customer_email, currency,
      subtotal_cents, tax_rate_bps, tax_cents, total_cents, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, invoiceNumber, sellerName, input.customerName, input.customerEmail, input.currency,
      totals.subtotalCents, totals.taxRateBps, totals.taxCents, totals.totalCents, timestamp, timestamp
    );
    const addItem = db.prepare(`INSERT INTO invoice_items (
      invoice_id, description, quantity, unit_price_cents, line_total_cents
    ) VALUES (?, ?, ?, ?, ?)`);
    for (const item of totals.items) {
      addItem.run(id, item.description, item.quantity, item.unitPriceCents, item.lineTotalCents);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {
    id, invoiceNumber, sellerName, customerName: input.customerName, customerEmail: input.customerEmail,
    currency: input.currency, status: 'unpaid', ...totals,
    createdAt: timestamp, updatedAt: timestamp, paidAt: null, paymentLinkSentAt: null, receiptUrl: null
  };
}

/** Records that the payment link was emailed. Only an unpaid invoice is updated. */
export function markPaymentLinkSent(db, id, timestamp = new Date().toISOString()) {
  db.prepare(`UPDATE invoices SET payment_link_sent_at = ?, updated_at = ?
    WHERE id = ? AND status = 'unpaid'`).run(timestamp, timestamp, id);
}
