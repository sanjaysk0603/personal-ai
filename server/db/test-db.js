require('dotenv').config();

const { init } = require('./schema');
const { db } = require('./client');

async function testDatabase() {
  await init();
  await db.execute('SELECT id FROM messages LIMIT 0');
  await db.execute('SELECT id FROM facts LIMIT 0');
  await db.execute('SELECT id FROM notes LIMIT 0');
  await db.execute('SELECT id FROM reminders LIMIT 0');
  console.log('Database connection and schema are available.');
}

testDatabase().catch(error => {
  console.error('Database check failed:', error.message);
  process.exitCode = 1;
});
