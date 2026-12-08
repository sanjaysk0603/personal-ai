function requireSecret(secret) {
  return (req, res, next) => {
    if (req.headers['x-api-secret'] !== secret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
  };
}

module.exports = { requireSecret };
