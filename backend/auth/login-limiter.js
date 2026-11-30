// Slows password guessing: after too many failed logins from one address, or
// for one account from one address, login is refused until the window ends.
// In memory only, so it resets on restart; enough for a single-instance demo.
export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_ACCOUNT = 5;
export const MAX_FAILURES_PER_ADDRESS = 20;
const MAX_ENTRIES = 10_000;

export function createLoginLimiter({ now = () => Date.now() } = {}) {
  const failures = new Map();

  const keys = (ip, email) => [
    [`account:${ip}:${email}`, MAX_FAILURES_PER_ACCOUNT],
    [`address:${ip}`, MAX_FAILURES_PER_ADDRESS]
  ];

  function current(key) {
    const entry = failures.get(key);
    if (entry && now() - entry.start >= WINDOW_MS) {
      failures.delete(key);
      return null;
    }
    return entry ?? null;
  }

  function prune() {
    if (failures.size < MAX_ENTRIES) return;
    for (const key of failures.keys()) current(key);
  }

  return {
    /** Seconds until login may be tried again, or 0 if it is allowed now. */
    retryAfterSeconds(ip, email) {
      let wait = 0;
      for (const [key, max] of keys(ip, email)) {
        const entry = current(key);
        if (entry && entry.count >= max) {
          wait = Math.max(wait, Math.ceil((entry.start + WINDOW_MS - now()) / 1000));
        }
      }
      return wait;
    },

    recordFailure(ip, email) {
      prune();
      for (const [key] of keys(ip, email)) {
        const entry = current(key);
        if (entry) entry.count += 1;
        else failures.set(key, { count: 1, start: now() });
      }
    },

    // A correct password clears the account's count, not the address's, so
    // one valid account cannot be used to reset guessing against others.
    recordSuccess(ip, email) {
      failures.delete(keys(ip, email)[0][0]);
    }
  };
}
