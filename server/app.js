const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { logger } = require('./utils/logger');
const { createChatRouter } = require('./routes/chat');
const healthRouter = require('./routes/health');
const { requireSecret } = require('./middleware/requireSecret');
const memoriesRouter = require('./routes/memories');
const conversationsRouter = require('./routes/conversations');
const appDataRouter = require('./routes/appData');

function createApp(apiSecret, chatService, chatStreamService, options = {}) {
  const app = express();
  const trustProxy = options.trustProxy ?? (process.env.TRUST_PROXY === undefined ? 1 : process.env.TRUST_PROXY);
  const proxySetting = trustProxy === 'false' ? false : trustProxy === 'true' ? true : /^\d+$/.test(String(trustProxy)) ? Number(trustProxy) : trustProxy;
  app.set('trust proxy', proxySetting);
  app.use(helmet());
  const origins = options.corsOrigins ?? (process.env.CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  app.use(cors({ origin(origin, callback) {
    if (!origin || origins.includes(origin)) return callback(null, true);
    return callback(null, false);
  } }));
  app.use((req, res, next) => {
    if (req.method === 'POST' && (req.path === '/chat' || req.path === '/chat/stream')) {
      const route = req.path;
      res.on('finish', () => {
        if (res.statusCode < 400 || res.locals.chatFailureLogged) return;
        const cause = res.locals.chatFailureCause || (res.statusCode === 429 ? 'rate_limit' : res.statusCode === 401 ? 'authentication' : res.statusCode === 400 ? 'validation' : 'internal');
        logger.error({ route, status: res.statusCode, cause }, 'Chat request failed');
      });
    }
    next();
  });
  app.use((req, res, next) => {
    const isChatPayload = req.method === 'POST' && (req.path === '/chat' || req.path === '/chat/stream');
    return express.json({ limit: isChatPayload ? '7mb' : '32kb' })(req, res, next);
  });
  app.use('/health', healthRouter);
  const windowMs = options.rateLimitWindowMs || Number(process.env.RATE_LIMIT_WINDOW_MS) || 60000;
  const limiter = (max, route) => rateLimit({ windowMs, limit: max, standardHeaders: 'draft-8', legacyHeaders: false, handler: (req, res) => {
    if (route) {
      res.locals.chatFailureLogged = true;
      logger.error({ route, status: 429, cause: 'rate_limit' }, 'Chat request failed');
    }
    return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' } });
  } });
  const chatRouter = createChatRouter(chatService, chatStreamService, {
    chatLimiter: limiter(options.chatRateLimitMax || Number(process.env.CHAT_RATE_LIMIT_MAX) || 30, '/chat'),
    streamLimiter: limiter(options.streamRateLimitMax || Number(process.env.STREAM_RATE_LIMIT_MAX) || 5, '/chat/stream'),
  });
  app.use('/chat', requireSecret(apiSecret), chatRouter);
  app.use('/conversations', requireSecret(apiSecret), limiter(options.conversationRateLimitMax || 60), conversationsRouter);
  app.use('/notes', requireSecret(apiSecret), limiter(60), appDataRouter.notes);
  app.use('/reminders', requireSecret(apiSecret), limiter(60), appDataRouter.reminders);
  app.use('/export', requireSecret(apiSecret), limiter(10), appDataRouter.exportRouter);
  app.use('/briefing', requireSecret(apiSecret), limiter(30), appDataRouter.briefingRouter);
  app.use(requireSecret(apiSecret), memoriesRouter);
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status === 400 ? 400 : 500;
    logger.error({ err: { name: error.name, message: error.message, status } }, 'Request failed');
    return res.status(status).json({ error: { code: status === 400 ? 'INVALID_JSON' : 'INTERNAL_ERROR', message: status === 400 ? 'Invalid JSON request body.' : 'Something went wrong.' } });
  });
  return app;
}

module.exports = { createApp };
