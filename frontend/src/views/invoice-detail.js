import { getInvoice } from '../api.js';
import { el } from '../dom.js';
import { formatMoney, formatTaxRate } from '../money.js';
import { errorBanner, formatDateTime, isAbort, link, loading, showUnexpectedError, statusBadge } from './shared.js';
import { showPayment } from './payment.js';
import { showUsdEstimate } from './usd-estimate.js';
import { showPaymentLinkPanel } from './payment-link.js';

function itemsTable(invoice) {
  const money = cents => el('td', { class: 'px-3 py-2 text-right tabular-nums', text: formatMoney(cents) });
  const totalRow = (label, cents, strong = false) => el('tr', { class: strong ? 'font-semibold' : '' }, [
    el('th', { scope: 'row', colspan: 3, class: 'px-3 py-2 text-right font-medium', text: label }),
    el('td', { class: 'px-3 py-2 text-right tabular-nums', text: formatMoney(cents) })
  ]);

  return el('table', { class: 'items-table w-full border-collapse rounded-md bg-white text-left shadow-sm' }, [
    el('thead', { class: 'bg-stone-100 text-sm text-stone-700' }, [
      el('tr', {}, [
        el('th', { scope: 'col', class: 'px-3 py-2 font-medium', text: 'Description' }),
        el('th', { scope: 'col', class: 'px-3 py-2 text-right font-medium', text: 'Qty' }),
        el('th', { scope: 'col', class: 'px-3 py-2 text-right font-medium', text: 'Rate' }),
        el('th', { scope: 'col', class: 'px-3 py-2 text-right font-medium', text: 'Amount' })
      ])
    ]),
    el('tbody', {}, invoice.items.map(item => el('tr', { class: 'border-t border-stone-200' }, [
      el('td', { class: 'px-3 py-2', text: item.description }),
      el('td', { class: 'px-3 py-2 text-right tabular-nums', text: item.quantity.toLocaleString('en-CA') }),
      money(item.unitPriceCents),
      money(item.lineTotalCents)
    ]))),
    el('tfoot', { class: 'border-t-2 border-stone-300' }, [
      totalRow('Subtotal', invoice.subtotalCents),
      totalRow(`Tax (${formatTaxRate(invoice.taxRateBps)})`, invoice.taxCents),
      totalRow('Total (CAD)', invoice.totalCents, true)
    ])
  ]);
}

function detailView(invoice, { staff }) {
  const dates = [`Issued ${formatDateTime(invoice.createdAt)}`];
  if (invoice.paidAt) dates.push(`Paid ${formatDateTime(invoice.paidAt)}`);

  return el('article', { class: 'invoice-detail space-y-6' }, [
    // Clients reach this page from their email; only staff get the way back to every invoice.
    staff && link('/', '← All invoices', 'text-sm text-brand-700 underline hover:text-brand-900'),
    el('header', { class: 'space-y-2' }, [
      el('div', { class: 'flex flex-wrap items-center gap-3' }, [
        el('h1', { class: 'break-all text-2xl font-semibold', tabindex: -1, text: `Invoice ${invoice.invoiceNumber}` }),
        statusBadge(invoice.status)
      ]),
      el('p', { class: 'text-sm text-stone-600', text: dates.join(' · ') })
    ]),
    el('dl', { class: 'grid gap-4 sm:grid-cols-2' }, [
      el('div', {}, [
        el('dt', { class: 'text-sm text-stone-600', text: 'From' }),
        el('dd', { class: 'font-medium', text: invoice.sellerName })
      ]),
      el('div', {}, [
        el('dt', { class: 'text-sm text-stone-600', text: 'Billed to' }),
        el('dd', { class: 'font-medium', text: invoice.customerName }),
        invoice.customerEmail && el('dd', { class: 'client-email text-sm text-stone-600', text: invoice.customerEmail })
      ])
    ]),
    itemsTable(invoice),
    el('section', { class: 'usd-estimate', 'aria-label': 'USD estimate', 'aria-live': 'polite' }),
    staff && el('section', { class: 'payment-link space-y-2 rounded-md border border-stone-200 bg-white p-4', 'aria-label': 'Payment link' }),
    el('section', { class: 'payment space-y-3', 'aria-label': 'Payment' })
  ]);
}

/**
 * Loads one invoice and renders it, or a not-found / error state.
 * `checkout` is the ?checkout= value Stripe adds when it sends the browser back.
 */
export async function renderInvoiceDetail(container, { id, signal, checkout = null, staff = false } = {}) {
  container.replaceChildren(loading('Loading invoice…'));

  let invoice;
  try {
    invoice = await getInvoice(id, { signal });
  } catch (error) {
    if (isAbort(error)) return null;
    if (error.code === 'INVOICE_NOT_FOUND' || error.code === 'INVALID_INVOICE_ID') {
      container.replaceChildren(el('div', { class: 'not-found space-y-3' }, [
        el('h1', { class: 'text-2xl font-semibold', tabindex: -1, text: 'Invoice not found' }),
        el('p', { class: 'text-stone-600', text: 'It may have been mistyped, or it does not exist.' }),
        staff && link('/', 'Back to all invoices')
      ]));
    } else {
      container.replaceChildren(errorBanner(`Could not load this invoice. ${error.message}`, () => {
        renderInvoiceDetail(container, { id, signal, checkout, staff }).catch(err => showUnexpectedError(container, err));
      }));
    }
    return null;
  }

  showInvoice(container, invoice, { signal, checkout, staff });
  return invoice;
}

function showInvoice(container, invoice, { signal, checkout, staff }) {
  container.replaceChildren(detailView(invoice, { staff }));
  showUsdEstimate(container.querySelector('.usd-estimate'), { invoiceId: invoice.id, signal });
  if (staff) showPaymentLinkPanel(container.querySelector('.payment-link'), { invoice, signal });
  showPayment(container.querySelector('.payment'), {
    invoice,
    checkout,
    signal,
    staff,
    // Polling saw the webhook's result: redraw the whole invoice as paid.
    onPaid: paid => showInvoice(container, paid, { signal, checkout, staff })
  });
}
