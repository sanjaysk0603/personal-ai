const REQUIRED_VARIABLES = [
  'GEMINI_API_KEY',
  'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN',
  'API_SECRET',
];

function getConfig(env = process.env) {
  const missing = REQUIRED_VARIABLES.filter(name => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const integerSetting = (name, fallback, min, max) => {
    const raw = env[name];
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
    return value;
  };

  return {
    geminiApiKey: env.GEMINI_API_KEY,
    tursoDatabaseUrl: env.TURSO_DATABASE_URL,
    tursoAuthToken: env.TURSO_AUTH_TOKEN,
    apiSecret: env.API_SECRET,
    geminiFallbackModel: env.GEMINI_FALLBACK_MODEL?.trim() || '',
    tavilyApiKey: env.TAVILY_API_KEY || '',
    port: Number(env.PORT || 3000),
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean),
    rateLimitWindowMs: integerSetting('RATE_LIMIT_WINDOW_MS', 60000, 1000, 3600000),
    chatRateLimitMax: integerSetting('CHAT_RATE_LIMIT_MAX', 30, 1, 10000),
    streamRateLimitMax: integerSetting('STREAM_RATE_LIMIT_MAX', 5, 1, 10000),
    dailyTokenBudget: integerSetting('DAILY_TOKEN_BUDGET', 1000000, 1, Number.MAX_SAFE_INTEGER),
    dailyTokenBudgetConfigured: Boolean(env.DAILY_TOKEN_BUDGET?.trim()),
  };
}

module.exports = { getConfig };
