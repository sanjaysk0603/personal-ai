const { db } = require('../db/client');

module.exports = {
  name: 'save_note',
  description: 'Save a note for the user to retrieve later.',
  parameters: {
    type: 'object',
    properties: { content: { type: 'string', description: 'The note text to save.' } },
    required: ['content'],
  },
  async execute({ content }) {
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('Note content must be a non-empty string.');
    }
    const cleanContent = content.trim().slice(0, 10000);
    const result = await db.execute({
      sql: 'INSERT INTO notes (content) VALUES (?)',
      args: [cleanContent],
    });
    return { id: Number(result.lastInsertRowid), content: cleanContent };
  },
};
