const crypto = require('node:crypto');

function secretMatches(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  return expectedBuffer.length === receivedBuffer.length && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}

function requireSecret(secret) {
  return (req, res, next) => {
    if (!secretMatches(secret, req.headers['x-api-secret'])) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    }
    next();
  };
}

module.exports = { requireSecret, secretMatches };
