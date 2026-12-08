const MAX_TOOL_ITERATIONS = 5;
const { logger } = require('../utils/logger');

function getText(parts = []) {
  return parts
    .filter(part => typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim();
}

function collectStrings(value, strings = []) {
  if (typeof value === 'string') strings.push(value);
  else if (Array.isArray(value)) value.forEach(item => collectStrings(item, strings));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => collectStrings(item, strings));
  return strings;
}

function sanitizeLogValue(value, args) {
  let safeValue = String(value || '');
  const secrets = [
    process.env.GEMINI_API_KEY,
    process.env.TAVILY_API_KEY,
    process.env.TURSO_AUTH_TOKEN,
    process.env.API_SECRET,
  ].filter(secret => typeof secret === 'string' && secret.length > 0);
  const inputs = collectStrings(args).filter(input => input.length > 0);

  for (const sensitiveValue of [...secrets, ...inputs].sort((a, b) => b.length - a.length)) {
    safeValue = safeValue.split(sensitiveValue).join('[redacted]');
  }
  return safeValue
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/tvly-[0-9A-Za-z_-]+/gi, '[redacted]')
    .slice(0, 300);
}

function getHttpStatus(error) {
  const status = error?.status ?? error?.statusCode ?? error?.response?.status;
  return Number.isInteger(status) ? status : null;
}

function makeToolError(error, toolName, args) {
  const name = sanitizeLogValue(error?.name || 'Error', args) || 'Error';
  const message = sanitizeLogValue(error?.message || 'Tool execution failed.', args);
  const stack = sanitizeLogValue(error?.stack || '', args);
  const httpStatus = getHttpStatus(error);

  logger.error({
    name,
    message,
    httpStatus,
    tool: sanitizeLogValue(toolName, args),
    stack,
  }, 'Tool execution failed');

  return { name, message, httpStatus };
}

function assertJsonValue(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value)) {
    throw new Error('Tool returned an invalid result.');
  }

  seen.add(value);
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    assertJsonValue(item, seen);
  }
  seen.delete(value);
}

function serializeToolResult(result) {
  assertJsonValue(result);
  return JSON.parse(JSON.stringify(result));
}

async function runToolLoop({ contents, tools, generate, execute, maxIterations = MAX_TOOL_ITERATIONS }) {
  const toolsUsed = new Set();
  const sources = new Map();
  const usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0, thinkingTokens: 0, model: '' };
  let finalText = '';

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const data = await generate(contents, tools);
    const metadata = data.usageMetadata || {};
    usage.promptTokens += Number(metadata.promptTokenCount || 0);
    usage.thinkingTokens += Number(metadata.thoughtsTokenCount || 0);
    usage.outputTokens += Number(metadata.candidatesTokenCount || 0) + Number(metadata.thoughtsTokenCount || 0);
    usage.totalTokens += Number(metadata.totalTokenCount ?? (Number(metadata.promptTokenCount || 0) + Number(metadata.candidatesTokenCount || 0) + Number(metadata.thoughtsTokenCount || 0)));
    if (data._model) usage.model = data._model;
    const candidate = data.candidates?.[0];
    const modelContent = candidate?.content;
    const parts = modelContent?.parts || [];
    const functionCalls = parts
      .map(part => part.functionCall)
      .filter(call => call && typeof call.name === 'string');

    finalText = getText(parts);
    if (functionCalls.length === 0) {
      return { reply: finalText, toolsUsed: [...toolsUsed], sources: [...sources.values()], usage: publicUsage(usage) };
    }

    if (modelContent) contents.push(modelContent);
    const responseParts = [];
    for (const call of functionCalls) {
      toolsUsed.add(call.name);
      try {
        const result = serializeToolResult(await execute(call.name, call.args || {}));
        if (call.name === 'web_search' && Array.isArray(result?.sources)) {
          for (const source of result.sources) {
            if (source.title && source.url) sources.set(source.url, source);
          }
        }
        responseParts.push({
          functionResponse: { name: call.name, response: { result } },
        });
      } catch (error) {
        const toolError = makeToolError(error, call.name, call.args || {});
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { error: toolError },
          },
        });
      }
    }
    contents.push({ role: 'function', parts: responseParts });
  }

  return {
    reply: finalText || 'I could not finish the request within the five tool-call limit.',
    toolsUsed: [...toolsUsed],
    sources: [...sources.values()],
    usage: publicUsage(usage),
  };
}

function publicUsage(usage) {
  return { promptTokens: usage.promptTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens, model: usage.model };
}

module.exports = { MAX_TOOL_ITERATIONS, runToolLoop };
