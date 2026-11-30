import { SESSION_COOKIE, findSessionUser, readCookie } from './sessions.js';

/** Sets req.user to the signed-in staff member, or null. Never rejects. */
export function loadUser(req, _res, next) {
  const token = readCookie(req.headers.cookie, SESSION_COOKIE);
  req.user = token ? findSessionUser(req.app.locals.db, token) : null;
  next();
}

/** Lets only signed-in staff through; everyone else gets 401 AUTH_REQUIRED. */
export function requireStaff(req, res, next) {
  if (req.user) return next();
  res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
}
