const express = require('express');
const { z } = require('zod');
const {
  createConversation, findConversation, listConversations, renameConversation,
  deleteConversation, getConversationMessages,
} = require('../services/memoryService');

const router = express.Router();
const idSchema = z.coerce.number().int().positive();
const createSchema = z.object({ title: z.string().trim().min(1).max(120).optional() }).optional();
const renameSchema = z.object({ title: z.string().trim().min(1).max(120) });
const messagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(),
});

router.post('/conversations', async (req, res, next) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid conversation title.' } });
  try {
    const title = parsed.data?.title || 'New conversation';
    const id = await createConversation(title);
    return res.status(201).json({ id, title });
  } catch (error) { return next(error); }
});

router.get('/conversations', async (req, res, next) => {
  try { return res.json({ conversations: await listConversations() }); } catch (error) { return next(error); }
});

router.patch('/conversations/:id', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  const body = renameSchema.safeParse(req.body);
  if (!id.success || !body.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Provide a valid conversation id and title.' } });
  try {
    if (!await renameConversation(id.data, body.data.title)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
    return res.json({ id: id.data, title: body.data.title });
  } catch (error) { return next(error); }
});

router.delete('/conversations/:id', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid conversation id.' } });
  try {
    if (!await deleteConversation(id.data)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
    return res.json({ deleted: true });
  } catch (error) { return next(error); }
});

router.get('/conversations/:id/messages', async (req, res, next) => {
  const id = idSchema.safeParse(req.params.id);
  const query = messagesQuery.safeParse(req.query);
  if (!id.success || !query.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid conversation message query.' } });
  try {
    if (!await findConversation(id.data)) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
    const messages = await getConversationMessages(id.data, query.data.limit, query.data.before);
    return res.json({ messages });
  } catch (error) { return next(error); }
});

module.exports = router;
