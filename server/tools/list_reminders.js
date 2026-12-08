const { db } = require('../db/client');

module.exports = {
  name: 'list_reminders',
  description: 'List saved reminders ordered by due date, earliest first.',
  parameters: { type: 'object', properties: {} },
  async execute() {
    const result = await db.execute('SELECT id, content, due_at, created_at FROM reminders ORDER BY due_at LIMIT 100');
    return result.rows;
  },
};
