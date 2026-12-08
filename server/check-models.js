const fs = require('node:fs');
const path = require('node:path');
const { checkModels } = require('./utils/modelCheck');

function readEnvValue(file, name) {
  if (!fs.existsSync(file)) return '';
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find(item => item.trim().startsWith(`${name}=`));
  if (!line) return '';
  return line.slice(line.indexOf('=') + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
}

async function main() {
  const envFile = path.resolve(process.cwd(), '.env');
  const apiKey = process.env.GEMINI_API_KEY || readEnvValue(envFile, 'GEMINI_API_KEY');
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL || readEnvValue(envFile, 'GEMINI_FALLBACK_MODEL');
  const result = await checkModels({ apiKey, fallbackModel });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { readEnvValue, main };
