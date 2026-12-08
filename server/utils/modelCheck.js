const CHAT_MODEL = 'gemini-3.1-flash-lite';
const EMBED_MODEL = 'gemini-embedding-001';

async function checkModels({ apiKey, fallbackModel = '', fetchImpl = globalThis.fetch }) {
  if (!apiKey) throw new Error('GEMINI_API_KEY is missing.');
  const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
  if (!response.ok) throw new Error(`Gemini ListModels request failed with status ${response.status}.`);
  const data = await response.json();
  const models = (data.models || []).map(model => ({
    name: model.name?.replace(/^models\//, ''),
    methods: model.supportedGenerationMethods || [],
  }));
  return {
    models: models.map(model => ({ name: model.name, generateContent: model.methods.includes('generateContent'), embedContent: model.methods.includes('embedContent') })),
    configured: {
      chat: { model: CHAT_MODEL, available: models.some(model => model.name === CHAT_MODEL && model.methods.includes('generateContent')) },
      fallback: fallbackModel ? { model: fallbackModel, available: models.some(model => model.name === fallbackModel && model.methods.includes('generateContent')) } : { model: '', available: false },
      embedding: { model: EMBED_MODEL, available: models.some(model => model.name === EMBED_MODEL && model.methods.includes('embedContent')) },
    },
  };
}

module.exports = { checkModels };
