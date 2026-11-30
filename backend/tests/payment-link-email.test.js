import assert from 'node:assert/strict';
import { test } from 'node:test';
import app from '../app.js';
import { createMailer, smtpOptionsFromEnv } from '../email/mailer.js';
import { appBaseUrlFromEnv, buildPaymentLinkEmail, paymentLinkUrl } from '../email/payment-link.js';
import { fakeMailer, input, startInvoiceApi } from './support/invoice-api.js';

const markPaid = (db, id) => db.prepare(
  "UPDATE invoices SET status = 'paid', paid_at = '2026-11-20T00:00:00.000Z' WHERE id = ?").run(id);

// ---------- HTTP ----------

test('staff send the payment link: the client gets an email with the invoice link', async t => {
  const { create, sendLink, mailer, url } = await startInvoiceApi(t);
  const invoice = await (await create({ ...input, customerName: 'Main Street Florist', customerEmail: 'ap@florist.test' })).json();
  assert.equal(invoice.customerEmail, 'ap@florist.test');
  assert.equal(invoice.paymentLinkSentAt, null);

  const response = await sendLink(invoice.id);
  assert.equal(response.status, 200);
  const updated = await response.json();
  assert.equal(updated.id, invoice.id);
  assert.equal(updated.status, 'unpaid');
  assert.equal(new Date(updated.paymentLinkSentAt).toISOString(), updated.paymentLinkSentAt);
  assert.equal(updated.updatedAt, updated.paymentLinkSentAt);

  assert.equal(mailer.sent.length, 1);
  const [message] = mailer.sent;
  assert.deepEqual(message.to, { name: 'Main Street Florist', address: 'ap@florist.test' });
  assert.equal(message.subject, `Invoice ${invoice.invoiceNumber} from asterisk*: $32.52 CAD`);
  const link = `${app.locals.appBaseUrl}/invoices/${invoice.id}`;
  assert.ok(message.text.includes(link), 'text body has the link');
  assert.ok(message.html.includes(`href="${link}"`), 'html body has the link');

  // The stored record shows when the link went out, also to the client.
  const detail = await (await fetch(`${url}/${invoice.id}`)).json();
  assert.equal(detail.paymentLinkSentAt, updated.paymentLinkSentAt);
});

test('the link can be sent again, and each send updates the time', async t => {
  const { create, sendLink, mailer, db } = await startInvoiceApi(t);
  const invoice = await (await create()).json();
  await sendLink(invoice.id);
  db.prepare("UPDATE invoices SET payment_link_sent_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(invoice.id);
  const again = await (await sendLink(invoice.id)).json();
  assert.equal(mailer.sent.length, 2);
  assert.notEqual(again.paymentLinkSentAt, '2026-01-01T00:00:00.000Z');
});

test('a paid invoice is never emailed for payment', async t => {
  const { create, sendLink, mailer, db } = await startInvoiceApi(t);
  const invoice = await (await create()).json();
  markPaid(db, invoice.id);
  const response = await sendLink(invoice.id);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'INVOICE_ALREADY_PAID');
  assert.equal(mailer.sent.length, 0);
});

test('an older invoice without a client email cannot be sent', async t => {
  const { create, sendLink, mailer, db } = await startInvoiceApi(t);
  const invoice = await (await create()).json();
  db.prepare('UPDATE invoices SET customer_email = NULL WHERE id = ?').run(invoice.id);
  const response = await sendLink(invoice.id);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'CLIENT_EMAIL_MISSING');
  assert.equal(mailer.sent.length, 0);
});

test('an unknown invoice is 404 for staff', async t => {
  const { sendLink, mailer } = await startInvoiceApi(t);
  const response = await sendLink('missing');
  assert.equal(response.status, 404);
  assert.equal(mailer.sent.length, 0);
});

test('with the Ethereal test mailbox, staff get a link to view the email; it is not stored', async t => {
  const previewUrl = 'https://ethereal.email/message/abc123';
  const { create, sendLink, url } = await startInvoiceApi(t, { mailer: fakeMailer({ mode: 'ethereal', previewUrl }) });
  const invoice = await (await create()).json();
  const sent = await (await sendLink(invoice.id)).json();
  assert.equal(sent.emailPreviewUrl, previewUrl);
  const detail = await (await fetch(`${url}/${invoice.id}`)).json();
  assert.equal('emailPreviewUrl' in detail, false, 'clients never see the preview link');
});

test('with real SMTP there is no preview link', async t => {
  const { create, sendLink } = await startInvoiceApi(t);
  const invoice = await (await create()).json();
  assert.equal((await (await sendLink(invoice.id)).json()).emailPreviewUrl, null);
});

test('an SMTP failure returns a generic error, hides SMTP details and records nothing', async t => {
  const { create, sendLink, db } = await startInvoiceApi(t, { mailer: fakeMailer({ fail: true }) });
  const invoice = await (await create()).json();
  const originalError = console.error;
  const logged = [];
  console.error = message => logged.push(message);
  t.after(() => { console.error = originalError; });

  const response = await sendLink(invoice.id);
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.equal(JSON.parse(body).error.code, 'EMAIL_SEND_FAILED');
  assert.ok(!body.includes('smtp.example.test') && !body.includes('user@example.test'));
  assert.deepEqual(logged, ['Payment link email failed: EAUTH']);
  assert.equal(db.prepare('SELECT payment_link_sent_at AS sent FROM invoices').get().sent, null);
});

test('new invoices require a valid client email, and staff can search by it', async t => {
  const { create, url, headers } = await startInvoiceApi(t);
  const { customerEmail: _omit, ...withoutEmail } = input;
  for (const body of [withoutEmail, { ...input, customerEmail: 'not-an-email' }]) {
    const response = await create(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.field, 'customerEmail');
  }
  const invoice = await (await create({ ...input, customerEmail: ' Billing@Kits-Coffee.test ' })).json();
  assert.equal(invoice.customerEmail, 'Billing@Kits-Coffee.test');
  const rows = await (await fetch(`${url}?q=kits-coffee`, { headers })).json();
  assert.deepEqual(rows.map(row => row.id), [invoice.id]);
});

// ---------- email content ----------

test('names in the email are escaped in HTML, so client input cannot inject markup', () => {
  const message = buildPaymentLinkEmail({
    invoice: {
      invoiceNumber: 'INV-0007', sellerName: 'asterisk*', totalCents: 126000,
      customerName: '<img src=x onerror=alert(1)> & "Co"', customerEmail: 'a@client.test'
    },
    link: 'https://studio.test/invoices/abc'
  });
  assert.ok(!message.html.includes('<img'));
  assert.ok(message.html.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;'));
  assert.equal(message.subject, 'Invoice INV-0007 from asterisk*: $1,260.00 CAD');
  assert.ok(message.text.startsWith('Hi <img src=x onerror=alert(1)> & "Co",'), 'plain text is not escaped');
});

test('APP_BASE_URL decides the link origin; bad values are refused at startup', () => {
  assert.equal(appBaseUrlFromEnv({}), 'http://localhost:5173');
  assert.equal(appBaseUrlFromEnv({ APP_BASE_URL: 'https://studio.onrender.com/' }), 'https://studio.onrender.com');
  assert.equal(appBaseUrlFromEnv({ APP_BASE_URL: 'https://studio.onrender.com/some/path?x=1' }), 'https://studio.onrender.com');
  for (const bad of ['studio.onrender.com', 'javascript:alert(1)', 'ftp://x.test', 'https://user:pw@x.test']) {
    assert.throws(() => appBaseUrlFromEnv({ APP_BASE_URL: bad }), /APP_BASE_URL/, bad);
  }
  assert.equal(paymentLinkUrl('https://studio.test', 'a1b2-c3'), 'https://studio.test/invoices/a1b2-c3');
  assert.equal(paymentLinkUrl('https://studio.test', '../admin'), 'https://studio.test/invoices/..%2Fadmin');
});

// ---------- mailer configuration ----------

test('SMTP settings are read from the environment and always use TLS', () => {
  assert.equal(smtpOptionsFromEnv({}), null);
  const options = smtpOptionsFromEnv({
    SMTP_HOST: 'sandbox.smtp.mailtrap.io', SMTP_PORT: '2525', SMTP_USER: 'u', SMTP_PASS: 'p',
    MAIL_FROM: 'asterisk* <billing@asterisk.test>'
  });
  assert.deepEqual(options.transport.auth, { user: 'u', pass: 'p' });
  assert.equal(options.transport.port, 2525);
  assert.equal(options.transport.secure, false);
  assert.equal(options.transport.requireTLS, true, 'STARTTLS is required, never plain text');
  assert.equal(options.from, 'asterisk* <billing@asterisk.test>');

  const implicit = smtpOptionsFromEnv({ SMTP_HOST: 'h', SMTP_PORT: '465', MAIL_FROM: 'x@y.test' });
  assert.equal(implicit.transport.secure, true);
  assert.equal(implicit.transport.auth, undefined);
  assert.equal(smtpOptionsFromEnv({ SMTP_HOST: 'h', MAIL_FROM: 'x@y.test' }).transport.port, 587);

  assert.throws(() => smtpOptionsFromEnv({ SMTP_HOST: 'h' }), /MAIL_FROM is required/);
  for (const port of ['0', '65536', 'abc', '25.5']) {
    assert.throws(() => smtpOptionsFromEnv({ SMTP_HOST: 'h', SMTP_PORT: port, MAIL_FROM: 'x@y.test' }), /SMTP_PORT/);
  }
});

const message = { to: { name: 'C', address: 'c@client.test' }, subject: 's', text: 't', html: 'h' };

test('with SMTP_HOST set, the mailer sends through that server from MAIL_FROM', async () => {
  const calls = [];
  const smtp = createMailer({ SMTP_HOST: 'h', MAIL_FROM: 'asterisk* <b@asterisk.test>' }, {
    createTransport: options => ({ sendMail: async sent => calls.push({ options, sent }) }),
    createTestAccount: () => assert.fail('no Ethereal account when SMTP is set')
  });
  assert.equal(smtp.mode, 'smtp');
  assert.deepEqual(await smtp.send(message), { previewUrl: null });
  assert.equal(calls[0].options.host, 'h');
  assert.equal(calls[0].sent.from, 'asterisk* <b@asterisk.test>');
  assert.equal(calls[0].sent.to.address, 'c@client.test');
});

function etherealFakes({ failFirstAccount = false, url = 'https://ethereal.email/message/msg1' } = {}) {
  const fakes = { accounts: 0, transports: [], sent: [] };
  fakes.createTestAccount = async () => {
    fakes.accounts += 1;
    if (failFirstAccount && fakes.accounts === 1) throw new Error('offline');
    return { user: 'u@ethereal.email', pass: 'p', smtp: { host: 'smtp.ethereal.email', port: 587, secure: false } };
  };
  fakes.createTransport = options => {
    fakes.transports.push(options);
    return { sendMail: async sent => { fakes.sent.push(sent); return { response: 'ok' }; } };
  };
  fakes.getTestMessageUrl = () => url;
  return fakes;
}

test('without SMTP_HOST, one Ethereal mailbox is created on first send and reused', async () => {
  const fakes = etherealFakes();
  const mailer = createMailer({}, fakes);
  assert.equal(mailer.mode, 'ethereal');
  assert.equal(fakes.accounts, 0, 'nothing is created until the first send');

  assert.deepEqual(await mailer.send(message), { previewUrl: 'https://ethereal.email/message/msg1' });
  await mailer.send(message);
  assert.equal(fakes.accounts, 1);
  assert.equal(fakes.transports.length, 1);
  assert.deepEqual(fakes.transports[0].auth, { user: 'u@ethereal.email', pass: 'p' });
  assert.equal(fakes.transports[0].requireTLS, true);
  assert.equal(fakes.sent[0].from, 'asterisk* <billing@asterisk.test>');
  assert.equal(fakes.sent[0].to.address, 'c@client.test');
});

test('if creating the Ethereal mailbox fails, that send fails and the next one retries', async () => {
  const fakes = etherealFakes({ failFirstAccount: true });
  const mailer = createMailer({}, fakes);
  await assert.rejects(mailer.send(message), /offline/);
  assert.deepEqual(await mailer.send(message), { previewUrl: 'https://ethereal.email/message/msg1' });
  assert.equal(fakes.accounts, 2);
});

test('a preview link that is not on ethereal.email is dropped', async () => {
  for (const url of [false, 'https://evil.test/message/1', 'https://ethereal.email.evil.test/message/1', 'javascript:alert(1)']) {
    const mailer = createMailer({}, etherealFakes({ url }));
    assert.deepEqual(await mailer.send(message), { previewUrl: null }, String(url));
  }
});
