import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { initializeDatabase, openDatabase, SCHEMA_VERSION } from '../db/database.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { DEMO_USERS, ensureDemoUsers, findUserByEmail } from '../auth/users.js';
import {
  SESSION_TTL_MS, createSession, findSessionUser, readCookie, sessionCookieOptions
} from '../auth/sessions.js';
import {
  MAX_FAILURES_PER_ACCOUNT, MAX_FAILURES_PER_ADDRESS, WINDOW_MS, createLoginLimiter
} from '../auth/login-limiter.js';
import { TEST_PASSWORD, input, sessionCookie, staffEmail, startInvoiceApi } from './support/invoice-api.js';

const otherEmail = DEMO_USERS[1].email;

// ---------- schema ----------

test('a fresh database has staff, sessions and client email at the latest version', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  assert.equal(SCHEMA_VERSION, 2);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
  const columns = db.prepare('PRAGMA table_info(invoices)').all().map(column => column.name);
  assert.ok(columns.includes('customer_email') && columns.includes('payment_link_sent_at'));
});

test('a version 1 database with invoices is upgraded in place and keeps them', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Build a real v1 database from the original schema, with one invoice.
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA user_version = 1');
  db.prepare(`INSERT INTO invoices (id, invoice_number, seller_name, customer_name, subtotal_cents,
    tax_rate_bps, tax_cents, total_cents, created_at, updated_at)
    VALUES ('old', 'INV-0001', 'asterisk*', 'Old client', 100, 0, 0, 100, 'x', 'x')`).run();

  initializeDatabase(db);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  const row = db.prepare('SELECT customer_name, customer_email, payment_link_sent_at FROM invoices').get();
  assert.deepEqual({ ...row }, { customer_name: 'Old client', customer_email: null, payment_link_sent_at: null });
  initializeDatabase(db); // running again changes nothing
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
});

test('a database from a newer version is refused and left unchanged', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA user_version = 3');
  assert.throws(() => initializeDatabase(db), /Unsupported database schema version: 3/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
});

// ---------- passwords ----------

test('passwords are stored as salted scrypt hashes and verified exactly', async () => {
  const first = await hashPassword('correct horse battery');
  const second = await hashPassword('correct horse battery');
  assert.match(first, /^scrypt\$32768\$8\$1\$[\w-]+\$[\w-]+$/);
  assert.ok(!first.includes('correct horse battery'));
  assert.notEqual(first, second, 'each hash has its own salt');
  assert.equal(await verifyPassword('correct horse battery', first), true);
  assert.equal(await verifyPassword('correct horse batterY', first), false);
  assert.equal(await verifyPassword('', first), false);
});

test('a malformed stored hash fails verification instead of throwing', async () => {
  for (const stored of [null, '', 'plain-text', 'scrypt$1$2$3', 'bcrypt$32768$8$1$c2FsdA$aGFzaA',
    'scrypt$x$8$1$c2FsdA$aGFzaA', 'scrypt$32768$8$1$c2FsdA$dG9vLXNob3J0']) {
    assert.equal(await verifyPassword('anything', stored), false, String(stored));
  }
});

// ---------- demo accounts ----------

test('demo accounts are created only when DEMO_USER_PASSWORD is set and long enough', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  assert.equal(await ensureDemoUsers(db, {}), 0);
  assert.equal(await ensureDemoUsers(db, { DEMO_USER_PASSWORD: '' }), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0);
  await assert.rejects(ensureDemoUsers(db, { DEMO_USER_PASSWORD: 'short-pass1' }), /at least 12 characters/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 0);

  assert.equal(await ensureDemoUsers(db, { DEMO_USER_PASSWORD: TEST_PASSWORD }), 2);
  const rows = db.prepare('SELECT email, password_hash FROM users ORDER BY email').all();
  assert.deepEqual(rows.map(row => row.email), ['alex@asterisk.test', 'sam@asterisk.test']);
  for (const row of rows) {
    assert.notEqual(row.password_hash, TEST_PASSWORD);
    assert.equal(await verifyPassword(TEST_PASSWORD, row.password_hash), true);
  }
});

test('changing DEMO_USER_PASSWORD replaces the old password and ends existing sessions', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  await ensureDemoUsers(db, { DEMO_USER_PASSWORD: TEST_PASSWORD });
  const user = findUserByEmail(db, staffEmail);
  const token = createSession(db, user.id);
  assert.ok(findSessionUser(db, token));

  assert.equal(await ensureDemoUsers(db, { DEMO_USER_PASSWORD: 'a-brand-new-password' }), 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 2, 'no duplicate accounts');
  const updated = findUserByEmail(db, staffEmail);
  assert.equal(updated.id, user.id);
  assert.equal(await verifyPassword(TEST_PASSWORD, updated.passwordHash), false);
  assert.equal(await verifyPassword('a-brand-new-password', updated.passwordHash), true);
  assert.equal(findSessionUser(db, token), null);
});

// ---------- sessions ----------

test('sessions store only a token hash and expire after eight hours', async t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  await ensureDemoUsers(db, { DEMO_USER_PASSWORD: TEST_PASSWORD });
  const { id } = findUserByEmail(db, staffEmail);
  const start = Date.parse('2026-11-29T12:00:00.000Z');
  const token = createSession(db, id, start);

  assert.match(token, /^[\w-]{43}$/);
  const row = db.prepare('SELECT token_hash, expires_at FROM sessions').get();
  assert.notEqual(row.token_hash, token);
  assert.equal(row.expires_at, new Date(start + SESSION_TTL_MS).toISOString());
  assert.equal(SESSION_TTL_MS, 8 * 60 * 60 * 1000);

  assert.deepEqual(findSessionUser(db, token, start + SESSION_TTL_MS - 1),
    { id, email: staffEmail, displayName: 'Alex Rivera' });
  assert.equal(findSessionUser(db, token, start + SESSION_TTL_MS), null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0, 'expired session is removed');
});

test('unknown, malformed and missing tokens find no user', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  for (const token of [undefined, null, '', 'x', 'a'.repeat(43), "' OR 1=1 --", 'a'.repeat(1000)]) {
    assert.equal(findSessionUser(db, token), null, String(token));
  }
});

test('the session cookie is read from a Cookie header and its flags depend on the environment', () => {
  assert.equal(readCookie('a=1; sid=abc; b=2', 'sid'), 'abc');
  assert.equal(readCookie('xsid=nope; sid=yes', 'sid'), 'yes');
  assert.equal(readCookie('a=1', 'sid'), null);
  assert.equal(readCookie(undefined, 'sid'), null);
  assert.deepEqual(sessionCookieOptions({ NODE_ENV: 'development' }),
    { httpOnly: true, sameSite: 'lax', secure: false, path: '/' });
  assert.equal(sessionCookieOptions({ NODE_ENV: 'production' }).secure, true);
});

// ---------- login limiter ----------

test('the limiter blocks an account after 5 failures and an address after 20, for 15 minutes', () => {
  let now = 0;
  const limiter = createLoginLimiter({ now: () => now });
  assert.equal(MAX_FAILURES_PER_ACCOUNT, 5);
  assert.equal(MAX_FAILURES_PER_ADDRESS, 20);

  for (let i = 0; i < MAX_FAILURES_PER_ACCOUNT - 1; i += 1) limiter.recordFailure('1.1.1.1', 'a@x.test');
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test'), 0, '4 failures still allowed');
  limiter.recordFailure('1.1.1.1', 'a@x.test');
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test'), WINDOW_MS / 1000);
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'b@x.test'), 0, 'other accounts are unaffected');
  assert.equal(limiter.retryAfterSeconds('2.2.2.2', 'a@x.test'), 0, 'other addresses are unaffected');

  now = WINDOW_MS - 1000;
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test'), 1);
  now = WINDOW_MS;
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test'), 0, 'the block ends with the window');

  for (let i = 0; i < MAX_FAILURES_PER_ADDRESS; i += 1) limiter.recordFailure('3.3.3.3', `user${i}@x.test`);
  assert.ok(limiter.retryAfterSeconds('3.3.3.3', 'fresh@x.test') > 0, 'spraying many accounts is blocked too');
});

test('a successful login clears the account count but not the address count', () => {
  const limiter = createLoginLimiter({ now: () => 0 });
  for (let i = 0; i < 4; i += 1) limiter.recordFailure('1.1.1.1', 'a@x.test');
  limiter.recordSuccess('1.1.1.1', 'a@x.test');
  for (let i = 0; i < 4; i += 1) limiter.recordFailure('1.1.1.1', 'a@x.test');
  assert.equal(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test'), 0);
  for (let i = 0; i < 12; i += 1) limiter.recordFailure('1.1.1.1', `other${i}@x.test`);
  assert.ok(limiter.retryAfterSeconds('1.1.1.1', 'a@x.test') > 0, '20 failures from the address in total');
});

// ---------- HTTP: who can reach what ----------

test('signed-out visitors cannot list, search, create or email invoices', async t => {
  const { db, url, create, sendLink, mailer } = await startInvoiceApi(t, { signIn: false });
  for (const path of ['', '?q=florist', '?limit=1']) {
    const response = await fetch(url + path);
    assert.equal(response.status, 401, path);
    assert.deepEqual(await response.json(), { error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
  }
  const response = await create(input, {});
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'AUTH_REQUIRED');
  assert.equal(db.prepare('SELECT count(*) AS n FROM invoices').get().n, 0, 'nothing is written');

  // An invoice made directly in the database: a signed-out caller still cannot email it.
  db.prepare(`INSERT INTO invoices (id, invoice_number, seller_name, customer_name, customer_email,
    subtotal_cents, tax_rate_bps, tax_cents, total_cents, created_at, updated_at)
    VALUES ('inv', 'INV-0001', 'asterisk*', 'C', 'c@client.test', 1, 0, 0, 1, 'x', 'x')`).run();
  assert.equal((await sendLink('inv', {})).status, 401);
  assert.equal(mailer.sent.length, 0);
});

test('a client with the invoice link can read it and its USD estimate without signing in', async t => {
  const { url, create } = await startInvoiceApi(t);
  const invoice = await (await create()).json();
  const detail = await fetch(`${url}/${invoice.id}`);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).id, invoice.id);
  const estimate = await fetch(`${url}/${invoice.id}/conversion`);
  assert.notEqual(estimate.status, 401);
});

test('the staff session reaches list and create', async t => {
  const { url, headers, create } = await startInvoiceApi(t);
  assert.equal((await create()).status, 201);
  const list = await fetch(url, { headers });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 1);
});

// ---------- HTTP: login, me, logout ----------

test('login sets a hardened session cookie and returns the user without secrets', async t => {
  const { origin, login } = await startInvoiceApi(t, { signIn: false });
  const response = await login();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { user: { email: staffEmail, displayName: 'Alex Rivera' } });

  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^sid=[\w-]{43};/);
  assert.match(cookie, /; HttpOnly/i);
  assert.match(cookie, /; SameSite=Lax/i);
  assert.match(cookie, /; Path=\//);
  assert.match(cookie, /; Max-Age=28800/);
  assert.doesNotMatch(cookie, /; Secure/i, 'Secure only in production');

  const me = await fetch(`${origin}/api/auth/me`, { headers: { Cookie: sessionCookie(response) } });
  assert.equal(me.status, 200);
  assert.deepEqual(await me.json(), { user: { email: staffEmail, displayName: 'Alex Rivera' } });
});

test('email is matched without regard to case or surrounding spaces', async t => {
  const { login } = await startInvoiceApi(t, { signIn: false });
  assert.equal((await login('  ALEX@Asterisk.TEST ')).status, 200);
});

test('a wrong password and an unknown email get the same answer and no cookie', async t => {
  const { login } = await startInvoiceApi(t, { signIn: false });
  for (const [email, password] of [[staffEmail, 'wrong-password-123'], ['nobody@asterisk.test', TEST_PASSWORD]]) {
    const response = await login(email, password);
    assert.equal(response.status, 401, email);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.deepEqual(await response.json(),
      { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
  }
});

test('malformed login requests are rejected before any password check', async t => {
  const { origin } = await startInvoiceApi(t, { signIn: false });
  const post = body => fetch(`${origin}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  for (const body of [{}, { email: staffEmail }, { password: TEST_PASSWORD },
    { email: 1, password: TEST_PASSWORD }, { email: staffEmail, password: ['x'] },
    { email: '   ', password: TEST_PASSWORD }, { email: staffEmail, password: '' },
    { email: 'a'.repeat(255), password: TEST_PASSWORD }, { email: staffEmail, password: 'x'.repeat(1025) },
    { email: staffEmail, password: TEST_PASSWORD, role: 'admin' }, [staffEmail, TEST_PASSWORD]]) {
    const response = await post(body);
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal((await response.json()).error.code, 'INVALID_LOGIN_REQUEST');
  }
  const noBody = await fetch(`${origin}/api/auth/login`, { method: 'POST' });
  assert.equal(noBody.status, 400);
});

test('after 5 wrong passwords even the right one is refused with Retry-After', async t => {
  const { login } = await startInvoiceApi(t, { signIn: false });
  for (let i = 0; i < 5; i += 1) assert.equal((await login(staffEmail, `wrong-${i}-password`)).status, 401);
  const blocked = await login(staffEmail, TEST_PASSWORD);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '900');
  assert.equal(blocked.headers.get('set-cookie'), null);
  assert.equal((await blocked.json()).error.code, 'TOO_MANY_ATTEMPTS');
  assert.equal((await login(otherEmail, TEST_PASSWORD)).status, 200, 'the other account still works');
});

test('logout ends the session on the server, not only in the browser', async t => {
  const { origin, url, headers } = await startInvoiceApi(t);
  const logout = await fetch(`${origin}/api/auth/logout`, { method: 'POST', headers });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /^sid=;.*Expires=Thu, 01 Jan 1970/);
  // Replaying the old cookie must fail everywhere.
  assert.equal((await fetch(`${origin}/api/auth/me`, { headers })).status, 401);
  assert.equal((await fetch(url, { headers })).status, 401);
  // Logging out again, or without a session, is harmless.
  assert.equal((await fetch(`${origin}/api/auth/logout`, { method: 'POST' })).status, 204);
});

test('signing in again replaces the old session token', async t => {
  const { origin, headers, login } = await startInvoiceApi(t);
  const again = await login(staffEmail, TEST_PASSWORD, headers);
  assert.equal(again.status, 200);
  const fresh = { Cookie: sessionCookie(again) };
  assert.notEqual(fresh.Cookie, headers.Cookie);
  assert.equal((await fetch(`${origin}/api/auth/me`, { headers })).status, 401, 'old token no longer works');
  assert.equal((await fetch(`${origin}/api/auth/me`, { headers: fresh })).status, 200);
});

test('an expired session is refused by the API', async t => {
  const { db, url, headers } = await startInvoiceApi(t);
  db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  const response = await fetch(url, { headers });
  assert.equal(response.status, 401);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
});

test('forged or garbled session cookies are treated as signed out, never as a server error', async t => {
  const { origin } = await startInvoiceApi(t, { signIn: false });
  for (const cookie of ['sid=', 'sid=forged', `sid=${'A'.repeat(43)}`, 'sid=%%%; sid=x', 'garbage']) {
    const response = await fetch(`${origin}/api/auth/me`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 401, cookie);
  }
});

test('me without a session is 401 and is never cached', async t => {
  const { origin } = await startInvoiceApi(t, { signIn: false });
  const response = await fetch(`${origin}/api/auth/me`);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).error.code, 'AUTH_REQUIRED');
});
