import { once } from 'node:events';
import { openDatabase } from '../../db/database.js';
import app from '../../app.js';
import { ensureDemoUsers, DEMO_USERS } from '../../auth/users.js';
import { createLoginLimiter } from '../../auth/login-limiter.js';

// Synthetic demo password for the unit suite only.
export const TEST_PASSWORD = 'unit-test-staff-password';
export const staffEmail = DEMO_USERS[0].email;

export const input = {
  customerName: 'Guest', customerEmail: 'guest@client.test', taxRateBps: 500,
  items: [
    { description: 'Donair', quantity: 2, unitPriceCents: 1299 },
    { description: 'Fries', quantity: 1, unitPriceCents: 499 }
  ]
};

/** A mailer that records messages instead of sending them. */
export function fakeMailer({ mode = 'smtp', fail = false, previewUrl = null } = {}) {
  const sent = [];
  return {
    mode,
    sent,
    async send(message) {
      if (fail) throw Object.assign(new Error('smtp.example.test rejected login for user@example.test'), { code: 'EAUTH' });
      sent.push(message);
      return { previewUrl };
    }
  };
}

/**
 * Starts the shared API on an isolated database with the demo staff accounts,
 * signed in as the first one. `headers` carries that session cookie; requests
 * sent without it act as a signed-out client.
 */
export async function startInvoiceApi(t, { signIn = true, mailer = fakeMailer() } = {}) {
  const db = openDatabase(':memory:');
  app.locals.db = db;
  app.locals.loginLimiter = createLoginLimiter();
  const originalMailer = app.locals.mailer;
  app.locals.mailer = mailer;
  t.after(() => { app.locals.mailer = originalMailer; });
  await ensureDemoUsers(db, { DEMO_USER_PASSWORD: TEST_PASSWORD });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db.close();
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/api/invoices`;
  const login = (email = staffEmail, password = TEST_PASSWORD, extra = {}) => fetch(`${origin}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify({ email, password })
  });
  const headers = {};
  if (signIn) {
    const response = await login();
    if (response.status !== 200) throw new Error(`Test sign-in failed with HTTP ${response.status}`);
    headers.Cookie = sessionCookie(response);
  }
  const create = (body = input, extraHeaders = headers) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify(body)
  });
  const sendLink = (id, extraHeaders = headers) =>
    fetch(`${url}/${id}/send-payment-link`, { method: 'POST', headers: extraHeaders });
  return { db, origin, url, headers, login, create, sendLink, mailer };
}

/** "sid=<token>" from a login response's Set-Cookie header. */
export function sessionCookie(response) {
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}
