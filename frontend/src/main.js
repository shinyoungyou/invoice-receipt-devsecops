import './style.css';
import { AUTH_REQUIRED_EVENT, getCurrentUser, logout } from './api.js';
import { el } from './dom.js';
import { interceptLinks, matchRoute, navigate } from './router.js';
import { renderInvoiceDetail } from './views/invoice-detail.js';
import { renderInvoiceForm } from './views/invoice-form.js';
import { renderInvoiceList } from './views/invoice-list.js';
import { renderLogin } from './views/login.js';
import { link, showUnexpectedError } from './views/shared.js';
import { STUDIO } from './studio.js';

const app = document.querySelector('#app');
const sessionArea = document.querySelector('#session');
const APP_NAME = `${STUDIO.name} invoices`;

// Staff screens. One invoice (by its link) and the client payment page are open to anyone.
const STAFF_ROUTES = new Set(['list', 'new']);

// The signed-in staff member; undefined until the first check with the server.
// This only decides what to show: the server enforces every permission itself.
let user;

// Aborts the previous screen's requests so a slow response cannot
// overwrite the screen the user has already moved to.
let current = null;

function showSession() {
  if (!sessionArea) return;
  if (!user) {
    sessionArea.replaceChildren();
    return;
  }
  sessionArea.replaceChildren(
    el('span', { class: 'session-user', text: user.displayName }),
    el('button', {
      type: 'button',
      class: 'sign-out rounded-md border border-stone-600 px-2 py-1 text-stone-200 hover:bg-stone-800',
      text: 'Sign out',
      onclick: () => { void signOut(); }
    })
  );
}

async function signOut() {
  try {
    await logout();
  } catch {
    // Even if the request fails, forget the session here; the server-side
    // session still expires on its own.
  }
  user = null;
  showSession();
  navigate('/login', { replace: true });
}

async function loadUser() {
  if (user !== undefined) return;
  try {
    user = await getCurrentUser();
  } catch {
    user = null; // server unreachable: treat as signed out; staff can retry from the sign-in page
  }
  showSession();
}

async function render({ moveFocus }) {
  current?.abort();
  current = new AbortController();
  const { signal } = current;

  try {
    await loadUser();
    if (signal.aborted) return;
    await renderRoute(matchRoute(location.pathname), signal);
  } catch (error) {
    // A bug in a view must not leave the page stuck on "Loading…".
    if (!signal.aborted) showUnexpectedError(app, error);
    return;
  }

  // After in-app navigation, move focus to the new heading for screen readers.
  if (moveFocus && !signal.aborted) app.querySelector('h1')?.focus();
}

async function renderRoute(route, signal) {
  if (STAFF_ROUTES.has(route.name) && !user) {
    navigate('/login', { replace: true });
    return;
  }

  switch (route.name) {
    case 'login':
      if (user) {
        navigate('/', { replace: true });
        return;
      }
      document.title = `Staff sign-in · ${APP_NAME}`;
      renderLogin(app, {
        onSignedIn: signedIn => {
          user = signedIn;
          showSession();
          navigate('/');
        }
      });
      break;
    case 'list': {
      document.title = `Invoices · ${APP_NAME}`;
      const query = new URLSearchParams(location.search).get('q') ?? '';
      await renderInvoiceList(app, { query, signal });
      break;
    }
    case 'new':
      document.title = `New invoice · ${APP_NAME}`;
      renderInvoiceForm(app, {
        onCreated: invoice => navigate(`/invoices/${encodeURIComponent(invoice.id)}`)
      });
      break;
    case 'detail':
    case 'pay': {
      document.title = `Invoice · ${APP_NAME}`;
      const checkout = new URLSearchParams(location.search).get('checkout');
      // The payment page always shows the client's view, with the Pay button,
      // even in a browser where a staff member is signed in.
      const staff = route.name === 'detail' && Boolean(user);
      const invoice = await renderInvoiceDetail(app, { id: route.id, signal, checkout, staff });
      if (invoice && !signal.aborted) document.title = `${invoice.invoiceNumber} · ${APP_NAME}`;
      break;
    }
    default:
      document.title = `Page not found · ${APP_NAME}`;
      app.replaceChildren(el('div', { class: 'space-y-3' }, [
        el('h1', { class: 'text-2xl font-semibold', tabindex: -1, text: 'Page not found' }),
        link('/', user ? 'Go to all invoices' : 'Go to the home page')
      ]));
  }
}

// A staff request found the session expired or ended: sign in again.
globalThis.addEventListener(AUTH_REQUIRED_EVENT, () => {
  user = null;
  showSession();
  navigate('/login', { replace: true });
});

// render() handles its own errors, so these calls are deliberately not awaited.
interceptLinks(document.body);
window.addEventListener('popstate', () => {
  void render({ moveFocus: true });
});
void render({ moveFocus: false });
