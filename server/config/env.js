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

  return {
    geminiApiKey: env.GEMINI_API_KEY,
    tursoDatabaseUrl: env.TURSO_DATABASE_URL,
    tursoAuthToken: env.TURSO_AUTH_TOKEN,
    apiSecret: env.API_SECRET,
    geminiFallbackModel: env.GEMINI_FALLBACK_MODEL?.trim() || '',
    tavilyApiKey: env.TAVILY_API_KEY || '',
    port: env.PORT || 3000,
  };
}

module.exports = { getConfig };
