import { createHash, randomBytes } from 'node:crypto';

export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const SESSION_COOKIE = 'sid';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const hashToken = token => createHash('sha256').update(token).digest('hex');

/** Starts a session and returns its token, which only the browser keeps. */
export function createSession(db, userId, now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, new Date(now).toISOString(), new Date(now + SESSION_TTL_MS).toISOString());
  return token;
}

/** Returns the signed-in user for a token, or null if it is unknown or expired. */
export function findSessionUser(db, token, now = Date.now()) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const row = db.prepare(`SELECT sessions.expires_at AS expiresAt, users.id, users.email,
      users.display_name AS displayName
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?`).get(hashToken(token));
  if (!row) return null;
  if (Date.parse(row.expiresAt) <= now) {
    deleteSession(db, token);
    return null;
  }
  return { id: row.id, email: row.email, displayName: row.displayName };
}

export function deleteSession(db, token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function deleteExpiredSessions(db, now = Date.now()) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now).toISOString());
}

/** Reads one cookie from a Cookie header without a parsing library. */
export function readCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

// HttpOnly keeps the token away from page scripts (XSS); SameSite=Lax stops
// other sites from sending it with cross-site POSTs (CSRF); Secure in
// production keeps it off plain HTTP. Logout clears the cookie with these
// same options; login adds maxAge.
export function sessionCookieOptions(env = process.env) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/'
  };
}
