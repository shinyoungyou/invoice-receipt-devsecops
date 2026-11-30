import { Router } from 'express';
import { hashPassword, verifyPassword } from './passwords.js';
import { findUserByEmail } from './users.js';
import {
  SESSION_COOKIE, SESSION_TTL_MS, createSession, deleteExpiredSessions, deleteSession, readCookie, sessionCookieOptions
} from './sessions.js';

const router = Router();
const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 1024;

// Unknown emails are checked against this hash, so a wrong email takes as long
// as a wrong password and response timing does not reveal which accounts exist.
let dummyHash;
const getDummyHash = () => (dummyHash ??= hashPassword('not-a-real-account-password'));

const publicUser = user => ({ email: user.email, displayName: user.displayName });
const fail = (res, status, code, message) => res.status(status).json({ error: { code, message } });

// Responses about the signed-in user must never be cached by the browser or a proxy.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  const extraKeys = Object.keys(req.body ?? {}).some(key => key !== 'email' && key !== 'password');
  if (typeof email !== 'string' || typeof password !== 'string' || extraKeys ||
      email.trim() === '' || email.length > MAX_EMAIL_LENGTH ||
      password === '' || password.length > MAX_PASSWORD_LENGTH) {
    return fail(res, 400, 'INVALID_LOGIN_REQUEST', 'Enter an email and password.');
  }

  const normalizedEmail = email.trim().toLowerCase();
  const { db, loginLimiter } = req.app.locals;
  const wait = loginLimiter.retryAfterSeconds(req.ip, normalizedEmail);
  if (wait > 0) {
    res.set('Retry-After', String(wait));
    return fail(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many failed sign-in attempts. Try again later.');
  }

  const user = findUserByEmail(db, normalizedEmail);
  const passwordMatches = await verifyPassword(password, user?.passwordHash ?? await getDummyHash());
  if (!user || !passwordMatches) {
    loginLimiter.recordFailure(req.ip, normalizedEmail);
    return fail(res, 401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  }

  loginLimiter.recordSuccess(req.ip, normalizedEmail);
  // A new token on every login prevents session fixation; the old one ends.
  deleteSession(db, readCookie(req.headers.cookie, SESSION_COOKIE));
  deleteExpiredSessions(db);
  res.cookie(SESSION_COOKIE, createSession(db, user.id), { ...sessionCookieOptions(), maxAge: SESSION_TTL_MS });
  res.json({ user: publicUser(user) });
});

router.post('/logout', (req, res) => {
  deleteSession(req.app.locals.db, readCookie(req.headers.cookie, SESSION_COOKIE));
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions());
  res.status(204).end();
});

router.get('/me', (req, res) => {
  if (!req.user) return fail(res, 401, 'AUTH_REQUIRED', 'Sign in to continue.');
  res.json({ user: publicUser(req.user) });
});

export default router;
