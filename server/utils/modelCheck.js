const CHAT_MODEL = 'gemini-3.1-flash-lite';
const EMBED_MODEL = 'gemini-embedding-001';
const CANDIDATE_MODELS = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];

async function checkModels({ apiKey, fallbackModel = '', fetchImpl = globalThis.fetch }) {
  if (!apiKey) throw new Error('GEMINI_API_KEY is missing.');
  const listedModels = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ key: apiKey, pageSize: '1000' });
    if (pageToken) params.set('pageToken', pageToken);
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models?${params}`);
    if (!response.ok) throw new Error(`Gemini ListModels request failed with status ${response.status}.`);
    const data = await response.json();
    listedModels.push(...(data.models || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  const models = listedModels.map(model => ({
    name: model.name?.replace(/^models\//, ''),
    methods: model.supportedGenerationMethods || [],
  }));
  const probes = [...new Set([CHAT_MODEL, fallbackModel, ...CANDIDATE_MODELS].filter(Boolean))];
  const checks = await Promise.all(probes.map(async model => {
    try {
      const result = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }] }),
      });
      return { model, status: result.status, worksOnFreeKey: result.ok };
    } catch {
      return { model, status: null, worksOnFreeKey: false };
    }
  }));
  let embeddingCheck;
  try {
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(EMBED_MODEL)}:embedContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: { parts: [{ text: 'test' }] } }),
    });
    let vectorLength = null;
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.embedding?.values)) vectorLength = data.embedding.values.length;
    }
    embeddingCheck = { model: EMBED_MODEL, status: response.status, vectorLength };
  } catch {
    embeddingCheck = { model: EMBED_MODEL, status: null, vectorLength: null };
  }
  return {
    models: models.map(model => ({ name: model.name, generateContent: model.methods.includes('generateContent'), embedContent: model.methods.includes('embedContent') })),
    configured: {
      chat: { model: CHAT_MODEL, available: models.some(model => model.name === CHAT_MODEL && model.methods.includes('generateContent')) },
      fallback: fallbackModel ? { model: fallbackModel, available: models.some(model => model.name === fallbackModel && model.methods.includes('generateContent')) } : { model: '', available: false },
      embedding: { model: EMBED_MODEL, available: models.some(model => model.name === EMBED_MODEL && model.methods.includes('embedContent')) },
    },
    generationChecks: checks,
    embeddingCheck,
  };
}

module.exports = { checkModels };
