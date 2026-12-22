import { Router } from 'express';
import type { Router as RouterType } from 'express';
import { notify, query, transaction } from '@funti3r/database';
import { createLogger, NotFoundError } from '@funti3r/shared-utils';

const logger = createLogger('UserService');
const router: RouterType = Router();

const isUuid = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** GET /users/me/passkeys: the caller's passkeys, so a lost device's can be spotted by name and last use. */
router.get('/users/me/passkeys', async (req, res) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  const rows = await query(
    `SELECT id, label, origin, created_at AS "createdAt", last_used_at AS "lastUsedAt"
       FROM user_credentials WHERE user_id = $1 ORDER BY created_at`,
    [userId],
  );
  res.json({ passkeys: rows.rows });
});

/**
 * DELETE /users/me/passkeys/:id: removes one of the caller's passkeys (a lost or replaced device). Never the last one:
 * an account with none could only be reached by an emailed link.
 */
router.delete('/users/me/passkeys/:id', async (req, res) => {
  const userId = req.headers['x-user-id'] as string | undefined;
  if (!userId) return res.status(401).json({ error: 'Not authenticated' });
  if (!isUuid(req.params.id)) throw new NotFoundError('Passkey');

  // The user row is locked first, so two removals for one account run one after the other: each would otherwise still
  // count the other's passkey (they delete different rows), and both could pass the "not the last one" check.
  const removed = await transaction(async (client) => {
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    return client.query<{ label: string | null }>(
      `DELETE FROM user_credentials
        WHERE id = $1 AND user_id = $2 AND (SELECT count(*) FROM user_credentials WHERE user_id = $2) > 1
        RETURNING label`,
      [req.params.id, userId],
    );
  });
  if (removed.rows.length === 0) {
    const exists = await query('SELECT 1 FROM user_credentials WHERE id = $1 AND user_id = $2', [req.params.id, userId]);
    if (exists.rows.length === 0) throw new NotFoundError('Passkey');
    return res.status(409).json({ error: 'This is your only passkey. Add another before removing it.' });
  }

  logger.info('Passkey removed', { userId, passkeyId: req.params.id });
  const label = removed.rows[0].label;
  await notify({
    userId, type: 'passkey_removed', title: 'Passkey removed',
    body: `A passkey${label ? ` named "${label}"` : ''} was removed from your account.`,
  });
  res.json({ removed: true });
});

export default router;
