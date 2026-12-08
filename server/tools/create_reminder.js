const { db } = require('../db/client');

module.exports = {
  name: 'create_reminder',
  description: 'Create a reminder. Resolve relative dates with get_current_datetime and provide due_at as an ISO 8601 date-time with an explicit timezone offset.',
  parameters: {
    type: 'object',
    properties: {
      content: { type: 'string', description: 'What the user wants to be reminded about.' },
      due_at: { type: 'string', description: 'ISO 8601 date-time including timezone, for example 2026-12-08T18:30:00+05:30.' },
    },
    required: ['content', 'due_at'],
  },
  async execute({ content, due_at: dueAt }) {
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('Reminder content must be a non-empty string.');
    }
    if (typeof dueAt !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(dueAt) || Number.isNaN(Date.parse(dueAt))) {
      throw new Error('Reminder due_at must be a valid ISO 8601 date-time with a timezone offset.');
    }

    const cleanContent = content.trim().slice(0, 1000);
    await db.execute({
      sql: 'INSERT INTO reminders (content, due_at) VALUES (?, ?)',
      args: [cleanContent, dueAt],
    });
    return { content: cleanContent, due_at: dueAt };
  },
};
