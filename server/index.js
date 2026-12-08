require('dotenv').config();

const { getConfig } = require('./config/env');

let config;
try {
  config = getConfig();
} catch (error) {
  console.error(`Configuration error: ${error.message}`);
  process.exit(1);
}

const { createApp } = require('./app');
const { init } = require('./db/schema');

init()
  .then(() => {
    const app = createApp(config.apiSecret);
    app.listen(config.port, () => {
      console.log(`Server running on port ${config.port}`);
    });
  })
  .catch(error => {
    console.error('Database initialization failed:', error.message);
    process.exit(1);
  });
