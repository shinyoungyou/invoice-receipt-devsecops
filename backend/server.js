import app from './app.js';
import { openDatabase } from './db/database.js';
import { ensureDemoUsers } from './auth/users.js';

const portText = process.env.PORT ?? '3000';
const port = Number(portText);
if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}
const host = process.env.HOST ?? '127.0.0.1';
const db = openDatabase();
app.locals.db = db;
try {
  const demoUsers = await ensureDemoUsers(db);
  if (demoUsers === 0) console.warn('DEMO_USER_PASSWORD is not set, so no staff account can sign in.');
} catch (error) {
  db.close();
  throw error;
}
console.log(`Payment link emails: ${app.locals.mailer.mode}`);
const server = app.listen(port, host, () => {
  console.log(`Invoice API listening on http://${host}:${port}`);
});
server.on('error', (error) => {
  db.close();
  console.error(`Server failed to start: ${error.code ?? 'UNKNOWN'}`);
  process.exitCode = 1;
});

function shutdown() {
  server.close((error) => {
    db.close();
    process.exitCode = error ? 1 : 0;
  });
  // Do not wait indefinitely for an active connection on shutdown.
  setTimeout(() => process.exit(1), 10000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
