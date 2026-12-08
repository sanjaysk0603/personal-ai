const { db } = require('../db/client');

module.exports = {
  name: 'list_notes',
  description: 'List the user’s saved notes, newest first.',
  parameters: { type: 'object', properties: {} },
  async execute() {
    const result = await db.execute('SELECT id, content, created_at FROM notes ORDER BY id DESC LIMIT 100');
    return result.rows;
  },
};
