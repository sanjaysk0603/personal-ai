require('dotenv').config();

const { getConfig } = require('./config/env');
const { logger } = require('./utils/logger');

let config;
try {
  config = getConfig();
} catch (error) {
  console.error(`Configuration error: ${error.message}`);
  process.exit(1);
}

const { createApp } = require('./app');
const { init } = require('./db/schema');
const { db } = require('./db/client');

let server;
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  const timeout = setTimeout(() => process.exit(1), 10000);
  timeout.unref();
  if (!server) return process.exit(0);
  server.close(async () => {
    try { await db.close(); } catch (error) { logger.error({ err: { name: error.name, message: error.message } }, 'Database close failed'); }
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

init()
  .then(() => {
    const app = createApp(config.apiSecret, undefined, undefined, config);
    server = app.listen(config.port, () => {
      logger.info({ port: config.port }, 'Server listening');
    });
  })
  .catch(error => {
    logger.error({ err: { name: error.name, message: error.message } }, 'Database initialization failed');
    process.exit(1);
  });
