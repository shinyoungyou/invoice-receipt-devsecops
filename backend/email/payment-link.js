const CAD = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });

/**
 * The public site address used in emailed links, from APP_BASE_URL. Links are
 * never built from the request's Host header, which a caller controls and
 * could point at a look-alike site (host header injection).
 */
export function appBaseUrlFromEnv(env = process.env) {
  const text = env.APP_BASE_URL?.trim() || 'http://localhost:5173';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('APP_BASE_URL must be an absolute http(s) URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('APP_BASE_URL must be an absolute http(s) URL.');
  }
  return url.origin;
}

/** The client's payment page. It always shows the Pay button, never the staff view. */
export function paymentLinkUrl(appBaseUrl, invoiceId) {
  return new URL(`/pay/${encodeURIComponent(invoiceId)}`, appBaseUrl).href;
}

const escapeHtml = text => String(text).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

/** The email that sends a client their invoice's payment link. */
export function buildPaymentLinkEmail({ invoice, link }) {
  const total = `${CAD.format(invoice.totalCents / 100)} CAD`;
  const subject = `Invoice ${invoice.invoiceNumber} from ${invoice.sellerName}: ${total}`;
  const text = [
    `Hi ${invoice.customerName},`,
    '',
    `${invoice.sellerName} has sent you invoice ${invoice.invoiceNumber} for ${total}.`,
    '',
    `View and pay it securely by card here:`,
    link,
    '',
    'After you pay, you can download your receipt from the same page.',
    '',
    `Thank you,`,
    invoice.sellerName
  ].join('\n');
  // Client and seller names are user input, so every value is escaped.
  const html = `<p>Hi ${escapeHtml(invoice.customerName)},</p>
<p>${escapeHtml(invoice.sellerName)} has sent you invoice <strong>${escapeHtml(invoice.invoiceNumber)}</strong>
for <strong>${escapeHtml(total)}</strong>.</p>
<p><a href="${escapeHtml(link)}">View and pay your invoice</a></p>
<p>After you pay, you can download your receipt from the same page.</p>
<p>Thank you,<br>${escapeHtml(invoice.sellerName)}</p>`;
  return {
    to: { name: invoice.customerName, address: invoice.customerEmail },
    subject,
    text,
    html
  };
}
