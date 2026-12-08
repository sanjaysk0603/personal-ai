const express = require('express');
const { listMemories, deleteMemory, forgetMemories, getProfile } = require('../services/memoryService');
const { getUsageStats } = require('../services/memoryService');
const { z } = require('zod');
const forgetBody = z.object({ query: z.string().trim().min(1).max(20000) });

const router = express.Router();
router.get('/memories', async (req, res, next) => {
  try { return res.json({ memories: await listMemories() }); } catch (error) { return next(error); }
});
router.delete('/memories/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  if (!z.coerce.number().int().positive().safeParse(req.params.id).success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid memory id.' } });
  try { await deleteMemory(id); return res.json({ deleted: true }); } catch (error) { return next(error); }
});
router.post('/memories/forget', async (req, res, next) => {
  const parsed = forgetBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'query must be a non-empty string.' } });
  try { return res.json({ deleted: await forgetMemories(parsed.data.query) }); } catch (error) { return next(error); }
});
router.get('/profile', async (req, res, next) => {
  try { return res.json(await getProfile()); } catch (error) { return next(error); }
});
router.get('/usage', async (req, res, next) => {
  try {
    const rawBudget = process.env.DAILY_TOKEN_BUDGET?.trim();
    const parsedBudget = rawBudget ? Number(rawBudget) : 1000000;
    const configured = Number.isFinite(parsedBudget) && parsedBudget > 0;
    const budget = configured ? parsedBudget : (rawBudget ? null : 1000000);
    return res.json(await getUsageStats(budget, configured));
  } catch (error) { return next(error); }
});

module.exports = router;
