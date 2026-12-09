const { db } = require('./client');

async function init() {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const messageColumns = await db.execute('PRAGMA table_info(messages)');
  if (!messageColumns.rows.some(column => column.name === 'conversation_id')) {
    await db.execute('ALTER TABLE messages ADD COLUMN conversation_id INTEGER REFERENCES conversations(id)');
  }
  const unassigned = await db.execute('SELECT COUNT(*) AS count FROM messages WHERE conversation_id IS NULL');
  if (Number(unassigned.rows[0]?.count || 0) > 0) {
    const previous = await db.execute({
      sql: 'INSERT INTO conversations (title) VALUES (?)',
      args: ['Earlier chat'],
    });
    await db.execute({
      sql: 'UPDATE messages SET conversation_id = ? WHERE conversation_id IS NULL',
      args: [Number(previous.lastInsertRowid)],
    });
    await db.execute({
      sql: `UPDATE conversations SET
        created_at = COALESCE((SELECT MIN(created_at) FROM messages WHERE conversation_id = ?), created_at),
        updated_at = COALESCE((SELECT MAX(created_at) FROM messages WHERE conversation_id = ?), updated_at)
        WHERE id = ?`,
      args: [Number(previous.lastInsertRowid), Number(previous.lastInsertRowid), Number(previous.lastInsertRowid)],
    });
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS facts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      embedding TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const columns = await db.execute('PRAGMA table_info(facts)');
  if (!columns.rows.some(column => column.name === 'importance')) {
    await db.execute('ALTER TABLE facts ADD COLUMN importance INTEGER NOT NULL DEFAULT 3');
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      through_message_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS usage_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      due_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      done INTEGER NOT NULL DEFAULT 0
    )
  `);
  const reminderColumns = await db.execute('PRAGMA table_info(reminders)');
  if (!reminderColumns.rows.some(column => column.name === 'done')) {
    await db.execute('ALTER TABLE reminders ADD COLUMN done INTEGER NOT NULL DEFAULT 0');
  }
}

module.exports = { init };
