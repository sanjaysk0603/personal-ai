const CHAT_MODEL = 'gemini-3.1-flash-lite';
const EMBED_MODEL = 'gemini-embedding-001';
const MAX_ATTEMPTS = 3;
const INITIAL_RETRY_DELAY_MS = 300;
const RETRY_JITTER_MS = 100;
const FRIENDLY_ERROR = 'I am having trouble responding right now. Please try again shortly.';

const { getToolDefinitions, executeTool } = require('../tools');
const { runToolLoop } = require('./toolLoop');
const { logger } = require('../utils/logger');

class GeminiApiError extends Error {
  constructor(status, model, cause) {
    super(`Gemini request failed${status ? ` with status ${status}` : ''}.`);
    this.name = 'GeminiApiError';
    this.status = status;
    this.model = model;
    this.causeType = cause;
  }
}

class GeminiServiceError extends Error {
  constructor(cause) {
    super(FRIENDLY_ERROR);
    this.name = 'GeminiServiceError';
    if (cause) this.cause = cause;
  }
}

function isRetryable(error) {
  return error instanceof GeminiApiError && (
    error.status === 404 || error.status === 429 || (error.status >= 500 && error.status <= 599)
  );
}

function logGemini404(url, model) {
  const endpoint = new URL(url).pathname;
  logger.error({ model, endpoint, status: 404 }, 'Gemini request returned 404');
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function modelUrl(model, method) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}?key=${process.env.GEMINI_API_KEY}`;
}

async function readGeminiStream(response, onText, model) {
  if (!response.body?.getReader) throw new GeminiApiError(response.status, model);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parts = [];
  let usageMetadata = {};
  const processEvent = line => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    const item = JSON.parse(payload);
    if (item.usageMetadata) usageMetadata = item.usageMetadata;
    for (const part of item.candidates?.[0]?.content?.parts || []) {
      if (typeof part.text === 'string') {
        parts.push({ text: part.text });
        onText(part.text);
      } else if (part.functionCall) parts.push(part);
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      lines.forEach(processEvent);
      if (done) break;
    }
    if (buffer) processEvent(buffer);
  } catch (error) {
    if (error instanceof GeminiApiError) throw error;
    throw new GeminiApiError(response.status, model);
  }
  return { candidates: [{ content: { role: 'model', parts } }], usageMetadata };
}

function createGeminiClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  sleep = wait,
  random = Math.random,
} = {}) {
  async function requestOnce(url, body) {
    const model = new URL(url).pathname.split('/').pop().split(':')[0];
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const timeout = error?.name === 'AbortError' || error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT';
      throw new GeminiApiError(undefined, model, timeout ? 'timeout' : undefined);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      if (response.status === 404) logGemini404(url, new URL(url).pathname.split('/').pop().split(':')[0]);
      throw new GeminiApiError(response.status, model);
    }
    if (!data || typeof data !== 'object') throw new GeminiApiError(response.status, model);
    return data;
  }

  async function requestWithRetry(url, body) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await requestOnce(url, body);
      } catch (error) {
        if (attempt === MAX_ATTEMPTS || !isRetryable(error)) throw error;
        const exponentialDelay = INITIAL_RETRY_DELAY_MS * (2 ** (attempt - 1));
        await sleep(exponentialDelay + Math.floor(random() * RETRY_JITTER_MS));
      }
    }
  }

  async function chatRequest(body, state = { selectedModel: CHAT_MODEL }) {
    if (state.selectedModel !== CHAT_MODEL) {
      try {
        const data = await requestOnce(modelUrl(state.selectedModel, 'generateContent'), body);
        logger.info({ model: state.selectedModel }, 'Gemini response received');
        data._model = state.selectedModel;
        return data;
      } catch (error) {
        throw new GeminiServiceError(error);
      }
    }

    try {
      const data = await requestWithRetry(modelUrl(CHAT_MODEL, 'generateContent'), body);
      logger.info({ model: CHAT_MODEL }, 'Gemini response received');
      data._model = CHAT_MODEL;
      return data;
    } catch (primaryError) {
      const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim();
      if (!fallbackModel || fallbackModel === CHAT_MODEL || !isRetryable(primaryError)) throw new GeminiServiceError(primaryError);

      state.selectedModel = fallbackModel;
      try {
        const data = await requestOnce(modelUrl(fallbackModel, 'generateContent'), body);
        logger.info({ model: fallbackModel }, 'Gemini response received');
        data._model = fallbackModel;
        return data;
      } catch (fallbackError) {
        throw new GeminiServiceError(fallbackError);
      }
    }
  }

  async function streamRequest(body, state, onText) {
    const model = state.selectedModel;
    const endpointPath = `/v1beta/models/${model}:streamGenerateContent`;
    const url = `https://generativelanguage.googleapis.com${endpointPath}?alt=sse&key=${process.env.GEMINI_API_KEY}`;
    const response = await fetchImpl(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 404) logGemini404(url, model);
      throw new GeminiApiError(response.status, model);
    }
    logger.info({ model }, 'Gemini response received');
    const data = await readGeminiStream(response, onText, model);
    data._model = model;
    return data;
  }

  async function streamChatWithTools(messages, systemInstruction, onText, { privateMode = false } = {}) {
    const contents = messages.map(message => ({ role: message.role, parts: message.parts || [{ text: message.text }] }));
    const definitions = getToolDefinitions({ privateMode });
    const tools = definitions.length ? [{ functionDeclarations: definitions }] : [];
    const state = { selectedModel: CHAT_MODEL };
    return runToolLoop({
      contents, tools, execute: (name, args) => executeTool(name, args, { privateMode }),
      generate: async (turnContents, turnTools) => {
        const body = { contents: turnContents };
        if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };
        if (turnTools.length) body.tools = turnTools;
        if (state.selectedModel !== CHAT_MODEL) {
          try { return await streamRequest(body, state, onText); }
          catch (error) { throw new GeminiServiceError(error); }
        }
        let primaryError;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
          try { return await streamRequest(body, state, onText); }
          catch (error) {
            primaryError = error;
            if (!isRetryable(error) || attempt === MAX_ATTEMPTS) break;
            const delay = INITIAL_RETRY_DELAY_MS * (2 ** (attempt - 1));
            await sleep(delay + Math.floor(random() * RETRY_JITTER_MS));
          }
        }
        {
          const fallback = process.env.GEMINI_FALLBACK_MODEL?.trim();
          if (!fallback || fallback === CHAT_MODEL || (!isRetryable(primaryError) && primaryError.status !== 404)) throw new GeminiServiceError(primaryError);
          state.selectedModel = fallback;
          try { return await streamRequest(body, state, onText); }
          catch (error) { throw new GeminiServiceError(error); }
        }
      },
    });
  }

  async function chat(messages, systemInstruction) {
    const body = {
      contents: messages.map(message => ({
        role: message.role,
        parts: [{ text: message.text }],
      })),
    };
    if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };

    const data = await chatRequest(body);
    return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  }

  async function chatWithTools(messages, systemInstruction, { privateMode = false } = {}) {
    const contents = messages.map(message => ({
      role: message.role,
      parts: message.parts || [{ text: message.text }],
    }));
    const definitions = getToolDefinitions({ privateMode });
    const tools = definitions.length > 0 ? [{ functionDeclarations: definitions }] : [];
    const state = { selectedModel: CHAT_MODEL };

    return runToolLoop({
      contents,
      tools,
      execute: (name, args) => executeTool(name, args, { privateMode }),
      generate: (turnContents, turnTools) => {
        const body = { contents: turnContents };
        if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };
        if (turnTools.length > 0) body.tools = turnTools;
        return chatRequest(body, state);
      },
    });
  }

  async function embed(text) {
    const body = {
      model: `models/${EMBED_MODEL}`,
      content: { parts: [{ text }] },
    };

    try {
      const data = await requestWithRetry(modelUrl(EMBED_MODEL, 'embedContent'), body);
      return data.embedding.values;
    } catch (error) {
      throw new GeminiServiceError(error);
    }
  }

  return { chat, chatWithTools, streamChatWithTools, embed };
}

const defaultClient = createGeminiClient();

module.exports = {
  ...defaultClient,
  createGeminiClient,
  GeminiServiceError,
  FRIENDLY_ERROR,
  CHAT_MODEL,
  EMBED_MODEL,
};
