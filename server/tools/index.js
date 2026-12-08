const fs = require('node:fs');
const path = require('node:path');

const tools = fs.readdirSync(__dirname)
  .filter(file => file.endsWith('.js') && file !== 'index.js')
  .map(file => require(path.join(__dirname, file)));

const toolsByName = new Map(tools.map(tool => [tool.name, tool]));

if (toolsByName.size !== tools.length) {
  throw new Error('Tool names must be unique.');
}

function isEnabled(tool) {
  return typeof tool.isEnabled !== 'function' || tool.isEnabled();
}

function getToolDefinitions() {
  return tools
    .filter(isEnabled)
    .map(({ name, description, parameters }) => ({ name, description, parameters }));
}

async function executeTool(name, args = {}) {
  const tool = toolsByName.get(name);
  if (!tool || !isEnabled(tool)) {
    throw new Error(`Tool "${name}" is unavailable.`);
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Tool arguments must be an object.');
  }
  return tool.execute(args);
}

module.exports = { getToolDefinitions, executeTool };
