import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { query } from '@funti3r/database';

const router: RouterType = Router();

router.get('/notifications', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  const limit = Math.min(Number(req.query.limit ?? 30), 100);
  const offset = Number(req.query.offset ?? 0);

  try {
    const [rows, unread] = await Promise.all([
      query(
        `SELECT id, type, title, body, entity_type, entity_id, read_at, created_at
           FROM notifications
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT $2 OFFSET $3`,
        [userId, limit, offset],
      ),
      query(
        `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
        [userId],
      ),
    ]);
    res.json({ notifications: rows.rows, unreadCount: Number(unread.rows[0].count) });
  } catch (err) {
    next(err);
  }
});

// Must be registered before /:id/read to avoid being captured by the param route
router.patch('/notifications/read-all', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    await query(
      `UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.patch('/notifications/:id/read', async (req, res, next) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });

  try {
    const result = await query(
      `UPDATE notifications SET read_at = NOW()
        WHERE id = $1 AND user_id = $2 AND read_at IS NULL
        RETURNING id`,
      [req.params.id, userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Notification not found' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export default router;
