import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  abortableFetch, appCalls, errorResponse, invoice, jsonResponse, staffUser, summary, withConversion, withSession
} from './support/fixtures.js';

let fetchMock;

async function start(path, respond = () => jsonResponse(200, []), { user = staffUser } = {}) {
  history.replaceState(null, '', path);
  fetchMock = abortableFetch(withSession(withConversion(respond), user));
  vi.stubGlobal('fetch', fetchMock);
  await import('../src/main.js');
}

const app = () => document.querySelector('#app');
const heading = () => app().querySelector('h1')?.textContent;

// Each test imports a fresh copy of main.js, which listens on window. Remove
// those listeners afterwards, or copies from earlier tests (with a different
// signed-in state) keep reacting to navigation and redirect each other.
let windowListeners = [];
const addWindowListener = window.addEventListener.bind(window);

beforeEach(() => {
  document.body.innerHTML = '<div id="session"></div><main id="app"></main>';
  vi.resetModules();
  windowListeners = [];
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    windowListeners.push([type, listener, options]);
    addWindowListener(type, listener, options);
  });
});

afterEach(() => {
  for (const [type, listener, options] of windowListeners) window.removeEventListener(type, listener, options);
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

test('the home page shows the invoice list', async () => {
  await start('/');

  await vi.waitFor(() => expect(app().querySelector('.empty-state')).not.toBeNull());
  expect(heading()).toBe('Invoices');
  expect(document.title).toBe('Invoices · asterisk* invoices');
});

test('the search term is read from the URL', async () => {
  await start('/?q=donair');

  await vi.waitFor(() => expect(appCalls(fetchMock)).toHaveLength(1));
  expect(appCalls(fetchMock)[0][0]).toContain('q=donair');
  expect(app().querySelector('#invoice-search').value).toBe('donair');
});

test('/invoices/new shows the form', async () => {
  await start('/invoices/new');

  await vi.waitFor(() => expect(heading()).toBe('New invoice'));
  expect(appCalls(fetchMock)).toHaveLength(0);
});

test('a Stripe return URL loads that invoice and passes on the checkout result', async () => {
  await start('/invoices/inv_1?checkout=success', () => jsonResponse(200, invoice({
    status: 'paid',
    paidAt: '2026-11-19T19:30:00.000Z',
    receiptUrl: '/api/invoices/inv_1/receipt'
  })));

  await vi.waitFor(() => expect(heading()).toBe('Invoice INV-0001'));
  expect(appCalls(fetchMock)[0][0]).toBe('/api/invoices/inv_1');
  expect(document.title).toBe('INV-0001 · asterisk* invoices');
  expect(app().querySelector('.payment-message').textContent).toMatch(/^Payment confirmed\. Paid on /);
});

test('a missing invoice keeps the generic title', async () => {
  await start('/invoices/missing', () => errorResponse(404, 'INVOICE_NOT_FOUND', 'Invoice not found.'));

  await vi.waitFor(() => expect(heading()).toBe('Invoice not found'));
  expect(document.title).toBe('Invoice · asterisk* invoices');
});

test('unknown paths show a not-found page', async () => {
  await start('/settings');

  await vi.waitFor(() => expect(heading()).toBe('Page not found'));
  expect(app().querySelector('a').getAttribute('href')).toBe('/');
});

test('clicking a row opens the invoice and moves focus to its heading', async () => {
  await start('/', url => url.startsWith('/api/invoices/')
    ? jsonResponse(200, invoice())
    : jsonResponse(200, [summary()]));
  await vi.waitFor(() => expect(app().querySelector('tbody a')).not.toBeNull());

  app().querySelector('tbody a').click();

  await vi.waitFor(() => expect(heading()).toBe('Invoice INV-0001'));
  expect(location.pathname).toBe('/invoices/inv_1');
  expect(document.activeElement).toBe(app().querySelector('h1'));
});

test('creating an invoice opens its detail page', async () => {
  await start('/invoices/new', (url, init) => init.method === 'POST'
    ? jsonResponse(201, invoice({ id: 'inv_new', invoiceNumber: 'INV-NEW' }))
    : jsonResponse(200, invoice({ id: 'inv_new', invoiceNumber: 'INV-NEW' })));
  await vi.waitFor(() => expect(heading()).toBe('New invoice'));
  const set = (field, value) => { app().querySelector(`[data-field="${field}"]`).value = value; };
  set('customerName', 'Customer');
  set('customerEmail', 'customer@client.test');
  set('items[0].description', 'Item');
  set('items[0].unitPriceCents', '5');

  app().querySelector('button[type="submit"]').click();

  await vi.waitFor(() => expect(heading()).toBe('Invoice INV-NEW'));
  expect(location.pathname).toBe('/invoices/inv_new');
});

test('leaving a page cancels its request so a late response cannot replace the new page', async () => {
  let slowSignal;
  await start('/invoices/slow', (url, init) => {
    slowSignal = init.signal;
    return new Promise(() => {});
  });
  await vi.waitFor(() => expect(slowSignal).toBeDefined());

  history.pushState(null, '', '/invoices/new');
  window.dispatchEvent(new PopStateEvent('popstate'));

  expect(slowSignal.aborted).toBe(true);
  await vi.waitFor(() => expect(heading()).toBe('New invoice'));
});

test('an unexpected error while rendering shows a message instead of a stuck loading screen', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  // A malformed invoice (items missing) makes the detail view throw a TypeError.
  await start('/invoices/inv_1', () => jsonResponse(200, invoice({ items: null })));

  await vi.waitFor(() => expect(app().querySelector('[role="alert"]')).not.toBeNull());
  expect(app().textContent).toContain('Something went wrong while showing this page.');
  expect(app().querySelector('[role="status"]')).toBeNull();
  expect(consoleError).toHaveBeenCalledWith(expect.any(TypeError));
  consoleError.mockRestore();
});

// ---------- staff sign-in ----------

const session = () => document.querySelector('#session');

test('a signed-out visitor opening a staff page is sent to the sign-in page', async () => {
  for (const path of ['/', '/?q=florist', '/invoices/new']) {
    for (const [type, listener, options] of windowListeners.splice(0)) window.removeEventListener(type, listener, options);
    vi.resetModules();
    document.body.innerHTML = '<div id="session"></div><main id="app"></main>';
    await start(path, () => jsonResponse(200, []), { user: null });

    await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));
    expect(location.pathname).toBe('/login');
    expect(document.title).toBe('Staff sign-in · asterisk* invoices');
    expect(appCalls(fetchMock)).toHaveLength(0);
    expect(session().textContent).toBe('');
  }
});

test('a client opening their payment link sees the invoice without signing in or staff links', async () => {
  await start('/pay/inv_1', () => jsonResponse(200, invoice()), { user: null });

  await vi.waitFor(() => expect(heading()).toBe('Invoice INV-0001'));
  expect(location.pathname).toBe('/pay/inv_1');
  expect(appCalls(fetchMock)[0][0]).toBe('/api/invoices/inv_1');
  expect(app().querySelector('a[href="/"]')).toBeNull();
  expect(app().querySelector('.send-link')).toBeNull();
  expect(app().querySelector('.pay')).not.toBeNull();
});

test('the payment link shows the Pay button even where a staff member is signed in', async () => {
  // Staff often test the emailed link in their own browser: it must still be the client's page.
  await start('/pay/inv_1', () => jsonResponse(200, invoice()));

  await vi.waitFor(() => expect(app().querySelector('.pay')).not.toBeNull());
  expect(heading()).toBe('Invoice INV-0001');
  expect(document.title).toBe('INV-0001 · asterisk* invoices');
  expect(app().querySelector('.payment-link')).toBeNull();
  expect(app().querySelector('a[href="/"]')).toBeNull();
});

test('the staff invoice page keeps the staff view without a Pay button', async () => {
  await start('/invoices/inv_1', () => jsonResponse(200, invoice()));

  await vi.waitFor(() => expect(app().querySelector('.send-link')).not.toBeNull());
  expect(app().querySelector('.pay')).toBeNull();
});

test('a client coming back from Stripe to the payment page sees the paid invoice', async () => {
  await start('/pay/inv_1?checkout=success', () => jsonResponse(200, invoice({
    status: 'paid', paidAt: '2026-05-01T10:00:00.000Z', receiptUrl: '/api/invoices/inv_1/receipt'
  })), { user: null });

  await vi.waitFor(() => expect(app().querySelector('.download-receipt')).not.toBeNull());
  expect(app().querySelector('.pay')).toBeNull();
});

test('signing in opens the invoice list and shows who is signed in', async () => {
  await start('/login', url => url === '/api/auth/login'
    ? jsonResponse(200, { user: staffUser })
    : jsonResponse(200, []), { user: null });
  await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));

  app().querySelector('#login-email').value = ' alex@asterisk.test ';
  app().querySelector('#login-password').value = 'demo-password';
  app().querySelector('button[type="submit"]').click();

  await vi.waitFor(() => expect(heading()).toBe('Invoices'));
  expect(location.pathname).toBe('/');
  const [, init] = appCalls(fetchMock).find(([url]) => url === '/api/auth/login');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body)).toEqual({ email: 'alex@asterisk.test', password: 'demo-password' });
  expect(session().querySelector('.session-user').textContent).toBe('Alex Rivera');
  expect(session().querySelector('.sign-out')).not.toBeNull();
});

test('a wrong password stays on the sign-in page with the server message and clears the password', async () => {
  await start('/login', () => errorResponse(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'), { user: null });
  await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));

  app().querySelector('#login-email').value = 'alex@asterisk.test';
  app().querySelector('#login-password').value = 'wrong';
  app().querySelector('button[type="submit"]').click();

  await vi.waitFor(() => expect(app().querySelector('.login-error').hidden).toBe(false));
  expect(app().querySelector('.login-error').textContent).toBe('Email or password is incorrect.');
  expect(app().querySelector('#login-password').value).toBe('');
  expect(location.pathname).toBe('/login');
});

test('an empty sign-in form is not sent', async () => {
  await start('/login', () => jsonResponse(200, {}), { user: null });
  await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));

  app().querySelector('button[type="submit"]').click();

  expect(app().querySelector('.login-error').textContent).toBe('Enter your work email and password.');
  expect(appCalls(fetchMock)).toHaveLength(0);
});

test('signed-in staff opening /login go straight to the list', async () => {
  await start('/login');

  await vi.waitFor(() => expect(heading()).toBe('Invoices'));
  expect(location.pathname).toBe('/');
});

test('signing out ends the session on the server and returns to the sign-in page', async () => {
  await start('/', (url) => url === '/api/auth/logout' ? new Response(null, { status: 204 }) : jsonResponse(200, []));
  await vi.waitFor(() => expect(session().querySelector('.sign-out')).not.toBeNull());

  session().querySelector('.sign-out').click();

  await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));
  const [, init] = appCalls(fetchMock).find(([url]) => url === '/api/auth/logout');
  expect(init.method).toBe('POST');
  expect(session().textContent).toBe('');
});

test('when the session expires, the next staff request returns the user to sign-in', async () => {
  await start('/', () => errorResponse(401, 'AUTH_REQUIRED', 'Sign in to continue.'));

  await vi.waitFor(() => expect(heading()).toBe('Staff sign-in'));
  expect(location.pathname).toBe('/login');
  expect(session().textContent).toBe('');
});
