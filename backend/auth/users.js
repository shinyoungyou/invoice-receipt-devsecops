import { hashPassword } from './passwords.js';

// Fictional asterisk* employees for the course demo. Their shared password
// comes from DEMO_USER_PASSWORD, never from source code (see backend/.env.example).
export const DEMO_USERS = Object.freeze([
  Object.freeze({ email: 'alex@asterisk.test', displayName: 'Alex Rivera' }),
  Object.freeze({ email: 'sam@asterisk.test', displayName: 'Sam Lee' })
]);
export const MIN_PASSWORD_LENGTH = 12;

export function findUserByEmail(db, email) {
  return db.prepare(`SELECT id, email, display_name AS displayName, password_hash AS passwordHash
    FROM users WHERE email = ?`).get(email) ?? null;
}

/**
 * Creates the demo staff accounts, or resets their password to the current
 * DEMO_USER_PASSWORD. Runs at every start, because a free hosting instance
 * loses its SQLite file on restart. Returns the number of accounts written;
 * 0 when DEMO_USER_PASSWORD is not set, in which case nobody can sign in.
 */
export async function ensureDemoUsers(db, env = process.env) {
  const password = env.DEMO_USER_PASSWORD;
  if (password === undefined || password === '') return 0;
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`DEMO_USER_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const hashes = await Promise.all(DEMO_USERS.map(() => hashPassword(password)));
  const now = new Date().toISOString();
  const upsert = db.prepare(`INSERT INTO users (email, display_name, password_hash, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (email) DO UPDATE SET display_name = excluded.display_name, password_hash = excluded.password_hash`);
  // A changed password must also end the sessions opened with the old one.
  const endSessions = db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    DEMO_USERS.forEach((user, index) => {
      endSessions.run(user.email);
      upsert.run(user.email, user.displayName, hashes[index], now);
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return DEMO_USERS.length;
}
