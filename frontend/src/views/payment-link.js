import { sendPaymentLink } from '../api.js';
import { el } from '../dom.js';
import { formatDateTime, isAbort, showUnexpectedError } from './shared.js';

// Test emails (no SMTP configured) go to an Ethereal mailbox. Only links to
// Ethereal's own message pages are shown, whatever the server sends.
const ETHEREAL_MESSAGE = 'https://ethereal.email/message/';
export const isTestEmailUrl = url => typeof url === 'string' && url.startsWith(ETHEREAL_MESSAGE);

const BUTTON_CLASS =
  'rounded-md border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-60';

/** The client's payment page: the same invoice page, opened without signing in. */
export function clientLink(invoiceId) {
  return new URL(`/invoices/${encodeURIComponent(invoiceId)}`, globalThis.location.origin).href;
}

/**
 * Staff-only panel on an unpaid invoice: email the payment link to the client,
 * or copy it. Calls `onSent(invoice)` with the server's updated invoice.
 * Returns nothing: every failure is shown in `section`.
 */
export function showPaymentLinkPanel(section, { invoice, signal, onSent }) {
  if (invoice.status === 'paid') {
    section.replaceChildren();
    return;
  }

  const status = el('p', { class: 'link-status text-sm text-stone-600', role: 'status' });
  const error = el('p', { role: 'alert', class: 'link-error text-sm text-red-700', hidden: true });
  const send = el('button', { type: 'button', class: `send-link ${BUTTON_CLASS}` });
  const copy = el('button', { type: 'button', class: `copy-link ${BUTTON_CLASS}`, text: 'Copy link' });
  const preview = el('a', {
    class: 'view-test-email text-sm text-brand-700 underline hover:text-brand-900',
    target: '_blank', rel: 'noopener noreferrer', text: 'View test email', hidden: true
  });

  function showStatus() {
    if (!invoice.customerEmail) {
      status.textContent = 'This invoice has no client email, so the link can only be copied.';
      send.hidden = true;
      return;
    }
    send.textContent = invoice.paymentLinkSentAt ? 'Resend payment link' : 'Email payment link';
    // No closing period: the formatted time can already end in "p.m.".
    status.textContent = invoice.paymentLinkSentAt
      ? `Sent to ${invoice.customerEmail} · ${formatDateTime(invoice.paymentLinkSentAt)}`
      : 'Not sent yet';
    if (isTestEmailUrl(invoice.emailPreviewUrl)) {
      preview.href = invoice.emailPreviewUrl;
      preview.hidden = false;
    }
  }

  send.addEventListener('click', () => {
    sendLink().catch(err => showUnexpectedError(section, err));
  });

  async function sendLink() {
    error.hidden = true;
    send.disabled = true;
    send.textContent = 'Sending…';
    try {
      invoice = await sendPaymentLink(invoice.id, { signal });
      onSent?.(invoice);
    } catch (err) {
      if (isAbort(err)) return;
      error.textContent = err.code === 'INVOICE_ALREADY_PAID'
        ? 'This invoice is already paid, so no payment link was sent.'
        : `The payment link was not sent. ${err.message}`;
      error.hidden = false;
    } finally {
      send.disabled = false;
      showStatus();
    }
  }

  copy.addEventListener('click', async () => {
    const url = clientLink(invoice.id);
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = 'Link copied';
    } catch {
      // Clipboard blocked (permissions, older browser): show the link to copy by hand.
      error.textContent = `Copy this link: ${url}`;
      error.hidden = false;
    }
  });

  showStatus();
  section.replaceChildren(
    el('h2', { class: 'text-lg font-medium', text: 'Payment link' }),
    status,
    el('div', { class: 'flex flex-wrap items-center gap-3' }, [send, copy, preview]),
    error
  );
}
