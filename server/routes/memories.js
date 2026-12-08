const express = require('express');
const { listMemories, deleteMemory, forgetMemories, getProfile } = require('../services/memoryService');

const router = express.Router();
router.get('/memories', async (req, res, next) => {
  try { return res.json({ memories: await listMemories() }); } catch (error) { return next(error); }
});
router.delete('/memories/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid memory id.' });
  try { await deleteMemory(id); return res.json({ deleted: true }); } catch (error) { return next(error); }
});
router.post('/memories/forget', async (req, res, next) => {
  if (typeof req.body?.query !== 'string' || !req.body.query.trim()) return res.status(400).json({ error: 'Missing "query" string in request body.' });
  try { return res.json({ deleted: await forgetMemories(req.body.query) }); } catch (error) { return next(error); }
});
router.get('/profile', async (req, res, next) => {
  try { return res.json(await getProfile()); } catch (error) { return next(error); }
});

module.exports = router;
