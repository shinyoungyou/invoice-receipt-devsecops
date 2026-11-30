import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  AUTH_REQUIRED_EVENT, getCurrentUser, login, logout, sendPaymentLink
} from '../src/api.js';
import { clientLink, showPaymentLinkPanel } from '../src/views/payment-link.js';
import { errorResponse, invoice, jsonResponse, staffUser } from './support/fixtures.js';

let fetchMock;
let section;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  section = document.createElement('section');
  document.body.append(section);
});

afterEach(() => {
  section.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const text = selector => section.querySelector(selector)?.textContent;

describe('API client', () => {
  test('login posts the email and password and resolves to the user', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { user: staffUser }));

    expect(await login('alex@asterisk.test', 'secret-password')).toEqual(staffUser);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ email: 'alex@asterisk.test', password: 'secret-password' });
  });

  test('getCurrentUser returns null for a signed-out visitor without raising the sign-in event', async () => {
    const listener = vi.fn();
    globalThis.addEventListener(AUTH_REQUIRED_EVENT, listener);
    fetchMock.mockResolvedValue(errorResponse(401, 'AUTH_REQUIRED', 'Sign in to continue.'));

    expect(await getCurrentUser()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    globalThis.removeEventListener(AUTH_REQUIRED_EVENT, listener);
  });

  test('getCurrentUser still reports other failures', async () => {
    fetchMock.mockResolvedValue(errorResponse(500, 'INTERNAL_ERROR', 'An unexpected error occurred.'));
    await expect(getCurrentUser()).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  test('logout accepts the empty 204 response', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await logout()).toBeNull();
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
  });

  test('a staff request that finds the session gone raises the sign-in event', async () => {
    const listener = vi.fn();
    globalThis.addEventListener(AUTH_REQUIRED_EVENT, listener);
    fetchMock.mockResolvedValue(errorResponse(401, 'AUTH_REQUIRED', 'Sign in to continue.'));

    await expect(sendPaymentLink('inv_1')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(listener).toHaveBeenCalledTimes(1);
    globalThis.removeEventListener(AUTH_REQUIRED_EVENT, listener);
  });

  test('sendPaymentLink posts to the invoice and refuses unsafe IDs', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, invoice()));
    await sendPaymentLink('inv_1');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/invoices/inv_1/send-payment-link');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    // Like the other invoice calls, a bad ID is refused before any request.
    await expect(Promise.resolve().then(() => sendPaymentLink('../auth/logout')))
      .rejects.toMatchObject({ code: 'INVALID_INVOICE_ID' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('payment link panel', () => {
  test('sending the link updates the status with the time it was sent', async () => {
    const onSent = vi.fn();
    const sent = invoice({ paymentLinkSentAt: '2026-11-29T19:00:00.000Z' });
    fetchMock.mockResolvedValue(jsonResponse(200, sent));
    showPaymentLinkPanel(section, { invoice: invoice(), onSent });

    section.querySelector('.send-link').click();
    expect(text('.send-link')).toBe('Sending…');
    expect(section.querySelector('.send-link').disabled).toBe(true);

    await vi.waitFor(() => expect(onSent).toHaveBeenCalledWith(sent));
    expect(text('.link-status')).toMatch(/^Sent to billing@customer\.test · .+ [ap]\.m\.$/);
    expect(text('.send-link')).toBe('Resend payment link');
    expect(section.querySelector('.send-link').disabled).toBe(false);
  });

  test('after a test email, staff get a link to view it in Ethereal', async () => {
    const previewUrl = 'https://ethereal.email/message/abc123';
    fetchMock.mockResolvedValue(jsonResponse(200, invoice({ paymentLinkSentAt: '2026-11-29T19:00:00.000Z', emailPreviewUrl: previewUrl })));
    showPaymentLinkPanel(section, { invoice: invoice() });
    expect(section.querySelector('.view-test-email').hidden).toBe(true);

    section.querySelector('.send-link').click();

    await vi.waitFor(() => expect(section.querySelector('.view-test-email').hidden).toBe(false));
    const link = section.querySelector('.view-test-email');
    expect(link.getAttribute('href')).toBe(previewUrl);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  test.each([null, 'https://evil.test/message/1', 'https://ethereal.email.evil.test/message/1', 'javascript:alert(1)'])(
    'a preview link %j that is not an Ethereal message is not shown', async previewUrl => {
      fetchMock.mockResolvedValue(jsonResponse(200, invoice({ paymentLinkSentAt: '2026-11-29T19:00:00.000Z', emailPreviewUrl: previewUrl })));
      showPaymentLinkPanel(section, { invoice: invoice() });

      section.querySelector('.send-link').click();

      await vi.waitFor(() => expect(text('.send-link')).toBe('Resend payment link'));
      expect(section.querySelector('.view-test-email').hidden).toBe(true);
      expect(section.querySelector('.view-test-email').getAttribute('href')).toBeNull();
    });

  test('a failed send shows why and keeps the button usable', async () => {
    fetchMock.mockResolvedValue(errorResponse(502, 'EMAIL_SEND_FAILED', 'The email could not be sent. Try again later.'));
    showPaymentLinkPanel(section, { invoice: invoice() });

    section.querySelector('.send-link').click();

    await vi.waitFor(() => expect(section.querySelector('.link-error').hidden).toBe(false));
    expect(text('.link-error')).toBe('The payment link was not sent. The email could not be sent. Try again later.');
    expect(text('.send-link')).toBe('Email payment link');
    expect(section.querySelector('.send-link').disabled).toBe(false);
  });

  test('an invoice paid meanwhile is reported plainly', async () => {
    fetchMock.mockResolvedValue(errorResponse(409, 'INVOICE_ALREADY_PAID', 'This invoice is already paid.'));
    showPaymentLinkPanel(section, { invoice: invoice() });

    section.querySelector('.send-link').click();

    await vi.waitFor(() => expect(text('.link-error')).toBe('This invoice is already paid, so no payment link was sent.'));
  });

  test('an invoice without a client email can only copy the link', () => {
    showPaymentLinkPanel(section, { invoice: invoice({ customerEmail: null }) });
    expect(section.querySelector('.send-link').hidden).toBe(true);
    expect(text('.link-status')).toBe('This invoice has no client email, so the link can only be copied.');
  });

  test('copy puts the client link on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    showPaymentLinkPanel(section, { invoice: invoice() });

    section.querySelector('.copy-link').click();

    await vi.waitFor(() => expect(text('.copy-link')).toBe('Link copied'));
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/invoices/inv_1`);
  });

  test('if the clipboard is blocked, the link is shown to copy by hand', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    showPaymentLinkPanel(section, { invoice: invoice() });

    section.querySelector('.copy-link').click();

    await vi.waitFor(() => expect(text('.link-error')).toBe(`Copy this link: ${location.origin}/invoices/inv_1`));
  });

  test('client links are on this site and encode the invoice ID', () => {
    expect(clientLink('inv_1')).toBe(`${location.origin}/invoices/inv_1`);
    expect(clientLink('a/b')).toBe(`${location.origin}/invoices/a%2Fb`);
  });

  test('a paid invoice shows no panel', () => {
    showPaymentLinkPanel(section, { invoice: invoice({ status: 'paid' }) });
    expect(section.children).toHaveLength(0);
  });
});
