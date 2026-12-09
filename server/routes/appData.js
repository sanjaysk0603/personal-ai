const express = require('express');
const { z } = require('zod');
const memory = require('../services/memoryService');

const idSchema = z.coerce.number().int().positive();
const zonedDateTime = z.string().refine(value => /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && !Number.isNaN(Date.parse(value)), 'Must be an ISO 8601 date-time with timezone.');
const reminderCreate = z.object({ text: z.string().trim().min(1).max(1000), dueAt: zonedDateTime });
const reminderPatch = z.object({
  text: z.string().trim().min(1).max(1000).optional(),
  dueAt: zonedDateTime.optional(),
  done: z.boolean().optional(),
}).refine(value => Object.keys(value).length > 0, 'At least one field is required.');

const notes = express.Router();
notes.get('/', async (req, res, next) => {
  try { return res.json({ notes: await memory.listNotes() }); } catch (error) { return next(error); }
});
notes.delete('/:id', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid note id.' } });
  try {
    if (!await memory.deleteNote(id.data)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Note not found.' } });
    return res.json({ deleted: true });
  } catch (error) { return next(error); }
});

const reminders = express.Router();
reminders.get('/', async (req, res, next) => {
  try { return res.json({ reminders: await memory.listReminders() }); } catch (error) { return next(error); }
});
reminders.post('/', async (req, res, next) => {
  const parsed = reminderCreate.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Provide reminder text and a zoned ISO 8601 dueAt.' } });
  try {
    const id = await memory.createReminder(parsed.data.text, parsed.data.dueAt);
    return res.status(201).json({ id, ...parsed.data, done: false });
  } catch (error) { return next(error); }
});
reminders.patch('/:id', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  const parsed = reminderPatch.safeParse(req.body);
  if (!id.success || !parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid reminder id or fields.' } });
  try {
    const reminder = await memory.updateReminder(id.data, parsed.data);
    if (!reminder) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Reminder not found.' } });
    return res.json(reminder);
  } catch (error) { return next(error); }
});
reminders.delete('/:id', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid reminder id.' } });
  try {
    if (!await memory.deleteReminder(id.data)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Reminder not found.' } });
    return res.json({ deleted: true });
  } catch (error) { return next(error); }
});

const exportRouter = express.Router();
exportRouter.get('/', async (req, res, next) => {
  const query = z.object({ conversationId: idSchema.optional() }).safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid conversationId.' } });
  try { return res.json(await memory.exportData(query.data.conversationId)); } catch (error) { return next(error); }
});

const briefingRouter = express.Router();
briefingRouter.get('/', async (req, res, next) => {
  try { return res.json(await memory.getBriefing()); } catch (error) { return next(error); }
});

module.exports = { notes, reminders, exportRouter, briefingRouter };
