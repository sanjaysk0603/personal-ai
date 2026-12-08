const CHAT_MODEL = 'gemini-3.1-flash-lite';
const EMBED_MODEL = 'gemini-embedding-001';
const { getToolDefinitions, executeTool } = require('../tools');
const { runToolLoop } = require('./toolLoop');

async function requestGemini(url, body, operation) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Gemini ${operation} failed: ${JSON.stringify(data)}`);
  }
  return data;
}

async function chat(messages, systemInstruction) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`;
  const body = {
    contents: messages.map(message => ({
      role: message.role,
      parts: [{ text: message.text }],
    })),
  };

  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  const data = await requestGemini(url, body, 'chat');
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
}

async function chatWithTools(messages, systemInstruction) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:generateContent?key=${process.env.GEMINI_API_KEY}`;
  const contents = messages.map(message => ({
    role: message.role,
    parts: message.parts || [{ text: message.text }],
  }));
  const definitions = getToolDefinitions();
  const tools = definitions.length > 0
    ? [{ functionDeclarations: definitions }]
    : [];

  return runToolLoop({
    contents,
    tools,
    execute: executeTool,
    generate: (turnContents, turnTools) => {
      const body = { contents: turnContents };
      if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };
      if (turnTools.length > 0) body.tools = turnTools;
      return requestGemini(url, body, 'chat');
    },
  });
}

async function embed(text) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${process.env.GEMINI_API_KEY}`;
  const data = await requestGemini(url, {
    model: `models/${EMBED_MODEL}`,
    content: { parts: [{ text }] },
  }, 'embedding');

  return data.embedding.values;
}

module.exports = { chat, chatWithTools, embed };
