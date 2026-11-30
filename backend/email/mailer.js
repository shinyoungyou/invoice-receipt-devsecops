import nodemailer from 'nodemailer';

export class EmailConfigError extends Error {}

export const ETHEREAL_WEB_ORIGIN = 'https://ethereal.email';

/**
 * SMTP settings from the environment, or null when SMTP_HOST is not set.
 */
export function smtpOptionsFromEnv(env = process.env) {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  const portText = env.SMTP_PORT?.trim() || '587';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    throw new EmailConfigError('SMTP_PORT must be an integer between 1 and 65535.');
  }
  const from = env.MAIL_FROM?.trim();
  if (!from) throw new EmailConfigError('MAIL_FROM is required when SMTP_HOST is set.');
  const user = env.SMTP_USER?.trim();
  // Port 465 uses TLS from the start; other ports must upgrade with STARTTLS,
  // so the password is never sent in plain text.
  const secure = port === 465;
  return {
    transport: {
      host,
      port,
      secure,
      requireTLS: !secure,
      auth: user ? { user, pass: env.SMTP_PASS ?? '' } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    },
    from
  };
}

/**
 * Returns { mode, send(message) }, where send resolves to { previewUrl }.
 *
 * - 'smtp' when SMTP_HOST is set: real delivery; previewUrl is null.
 * - 'ethereal' otherwise: the first send creates a throwaway Ethereal test
 *   mailbox (Nodemailer's fake SMTP service). Nothing reaches the client's
 *   real inbox; previewUrl opens the email as the client would see it.
 *   The mailbox lasts until the server restarts.
 */
export function createMailer(env = process.env, {
  createTransport = nodemailer.createTransport,
  createTestAccount = nodemailer.createTestAccount,
  getTestMessageUrl = nodemailer.getTestMessageUrl
} = {}) {
  const smtp = smtpOptionsFromEnv(env);
  if (smtp) {
    const transporter = createTransport(smtp.transport);
    return {
      mode: 'smtp',
      async send(message) {
        await transporter.sendMail({ ...message, from: smtp.from });
        return { previewUrl: null };
      }
    };
  }

  const from = env.MAIL_FROM?.trim() || 'asterisk* <billing@asterisk.test>';
  let ready = null;
  function etherealTransport() {
    // A failed attempt (offline, Ethereal down) is forgotten so the next send retries.
    ready ??= Promise.resolve(createTestAccount()).then(account => createTransport({
      host: account.smtp.host,
      port: account.smtp.port,
      secure: account.smtp.secure,
      requireTLS: !account.smtp.secure,
      auth: { user: account.user, pass: account.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    })).catch(error => {
      ready = null;
      throw error;
    });
    return ready;
  }

  return {
    mode: 'ethereal',
    async send(message) {
      const transporter = await etherealTransport();
      const info = await transporter.sendMail({ ...message, from });
      const url = getTestMessageUrl(info);
      // Only ever hand back a link to Ethereal's own site.
      const previewUrl = typeof url === 'string' && url.startsWith(`${ETHEREAL_WEB_ORIGIN}/message/`) ? url : null;
      return { previewUrl };
    }
  };
}
