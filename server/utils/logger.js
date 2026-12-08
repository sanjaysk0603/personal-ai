const pino = require('pino');

const logger = pino({
  redact: {
    paths: ['req.headers.x-api-secret', 'req.headers.authorization', 'apiKey', 'api_key', 'token', 'secret'],
    censor: '[redacted]',
  },
});

module.exports = { logger };
