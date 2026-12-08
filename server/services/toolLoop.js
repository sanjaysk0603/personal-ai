const MAX_TOOL_ITERATIONS = 5;

function getText(parts = []) {
  return parts
    .filter(part => typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim();
}

async function runToolLoop({ contents, tools, generate, execute, maxIterations = MAX_TOOL_ITERATIONS }) {
  const toolsUsed = new Set();
  const sources = new Map();
  let finalText = '';

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const data = await generate(contents, tools);
    const candidate = data.candidates?.[0];
    const modelContent = candidate?.content;
    const parts = modelContent?.parts || [];
    const functionCalls = parts
      .map(part => part.functionCall)
      .filter(call => call && typeof call.name === 'string');

    finalText = getText(parts);
    if (functionCalls.length === 0) {
      return { reply: finalText, toolsUsed: [...toolsUsed], sources: [...sources.values()] };
    }

    if (modelContent) contents.push(modelContent);
    const responseParts = [];
    for (const call of functionCalls) {
      toolsUsed.add(call.name);
      try {
        const result = await execute(call.name, call.args || {});
        if (call.name === 'web_search' && Array.isArray(result?.sources)) {
          for (const source of result.sources) {
            if (source.title && source.url) sources.set(source.url, source);
          }
        }
        responseParts.push({
          functionResponse: { name: call.name, response: { result } },
        });
      } catch (error) {
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { error: error.message || 'Tool execution failed.' },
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
  };
}

module.exports = { MAX_TOOL_ITERATIONS, runToolLoop };
