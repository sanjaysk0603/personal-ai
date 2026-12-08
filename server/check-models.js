require('dotenv').config();

const { checkModels } = require('./utils/modelCheck');

async function main() {
  const result = await checkModels({
    apiKey: process.env.GEMINI_API_KEY,
    fallbackModel: process.env.GEMINI_FALLBACK_MODEL || '',
  });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
