import { login } from '../api.js';
import { el } from '../dom.js';
import { STUDIO } from '../studio.js';

const INPUT_CLASS =
  'mt-1 block w-full rounded-md border border-stone-300 bg-white px-3 py-2 ' +
  'focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500';
const LABEL_CLASS = 'block text-sm font-medium text-stone-700';

/**
 * Renders the staff sign-in form. Calls `onSignedIn(user)` after the server
 * accepts the email and password and sets the session cookie.
 */
export function renderLogin(container, { onSignedIn }) {
  const email = el('input', {
    id: 'login-email', type: 'email', name: 'email', class: INPUT_CLASS,
    autocomplete: 'username', required: true, maxlength: 254
  });
  const password = el('input', {
    id: 'login-password', type: 'password', name: 'password', class: INPUT_CLASS,
    autocomplete: 'current-password', required: true, maxlength: 1024
  });
  const error = el('p', {
    role: 'alert', tabindex: -1,
    class: 'login-error rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800', hidden: true
  });
  const submit = el('button', {
    type: 'submit',
    class: 'w-full rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-60',
    text: 'Sign in'
  });

  const form = el('form', { class: 'login-form space-y-4', novalidate: true, 'aria-labelledby': 'login-title' }, [
    el('div', { class: 'space-y-1' }, [
      el('h1', { id: 'login-title', class: 'text-2xl font-semibold', tabindex: -1, text: 'Staff sign-in' }),
      el('p', { class: 'text-stone-600', text: `${STUDIO.name} staff only.` })
    ]),
    error,
    el('div', {}, [el('label', { for: 'login-email', class: LABEL_CLASS, text: 'Work email' }), email]),
    el('div', {}, [el('label', { for: 'login-password', class: LABEL_CLASS, text: 'Password' }), password]),
    submit
  ]);

  function showError(message) {
    error.textContent = message;
    error.hidden = false;
    error.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.hidden = true;
    if (!email.value.trim() || !password.value) {
      showError('Enter your work email and password.');
      return;
    }

    submit.disabled = true;
    submit.textContent = 'Signing in…';
    try {
      const user = await login(email.value.trim(), password.value);
      onSignedIn(user);
    } catch (err) {
      // Never say which part was wrong; the server's message is deliberately generic.
      password.value = '';
      showError(err.message ?? 'Could not sign in. Try again.');
      submit.disabled = false;
      submit.textContent = 'Sign in';
    }
  });

  container.replaceChildren(el('div', { class: 'mx-auto max-w-sm rounded-lg bg-white p-6 shadow-sm' }, [form]));
  return form;
}
