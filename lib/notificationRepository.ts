import { getConnection } from "./db";
import { NOTIFY_BATCH, NOTIFY_HOLD_HOURS, NOTIFY_MAX_RETRIES, NOTIFY_RETRY_MINUTES } from "./constants";

// FR4: the account messages; order messages are queued by checkout (FR24) and the timer (FR27)
export type AccountMessage = "signup" | "login";

// FR4, NFR9: queue a message only if the user has opted in; the check is part of the insert itself,
// so a message can never be queued for someone who has not. Returns whether a row was queued.
export async function queueAccountMessage(userId: string, type: AccountMessage): Promise<boolean> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `INSERT INTO notification_queue (user_id, message_type)
       SELECT id, :messageType FROM users WHERE id = :userId AND notify_opt_in = 1`,
      { messageType: type, userId },
      { autoCommit: true }
    );
    return result.rowsAffected === 1;
  } finally {
    await connection.close();
  }
}

// NFR9: messages still waiting for a user who has since turned notifications off are never sent
export async function cancelOptedOut(): Promise<number> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `UPDATE notification_queue q
       SET status = 'cancelled', last_error = 'The user turned notifications off'
       WHERE q.status = 'pending'
         AND EXISTS (SELECT 1 FROM users u WHERE u.id = q.user_id AND u.notify_opt_in = 0)`,
      {},
      { autoCommit: true }
    );
    return result.rowsAffected ?? 0;
  } finally {
    await connection.close();
  }
}

// Decision: messages of a user who opted in but never connected Discord wait 24 hours, then fail
export async function expireUnlinked(): Promise<number> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `UPDATE notification_queue q
       SET status = 'failed', last_error = 'Discord was not connected within ${NOTIFY_HOLD_HOURS} hours'
       WHERE q.status = 'pending' AND q.created_at < SYSDATE - ${NOTIFY_HOLD_HOURS} / 24
         AND EXISTS (SELECT 1 FROM users u
                     WHERE u.id = q.user_id AND u.notify_opt_in = 1 AND u.discord_user_id IS NULL)`,
      {},
      { autoCommit: true }
    );
    return result.rowsAffected ?? 0;
  } finally {
    await connection.close();
  }
}

// NFR8: the messages ready to send now, oldest first: pending, for an opted-in user with Discord connected,
// and either never tried or last tried at least a minute ago
export async function listDueMessages(): Promise<number[]> {
  const connection = await getConnection();
  try {
    const result = await connection.execute(
      `SELECT q.id FROM notification_queue q JOIN users u ON u.id = q.user_id
       WHERE q.status = 'pending' AND u.notify_opt_in = 1 AND u.discord_user_id IS NOT NULL
         AND (q.last_attempt_at IS NULL OR q.last_attempt_at <= SYSDATE - ${NOTIFY_RETRY_MINUTES} / 1440)
       ORDER BY q.created_at, q.id
       FETCH FIRST ${NOTIFY_BATCH} ROWS ONLY`
    );
    return (result.rows as unknown[][]).map(([id]) => Number(id));
  } finally {
    await connection.close();
  }
}

// One message, with what its text needs
export interface QueuedMessage {
  id: number;
  type: string;
  orderId: number | null;
  orderTotal: number | null;
  createdAt: string; // formatted by Oracle, from its own clock
  firstName: string;
  discordUserId: string;
}

export type DeliveryResult = "sent" | "retry" | "failed" | "skipped";

// NFR8: lock one message, send it with send(), and record the outcome, all in one transaction.
// SKIP LOCKED means a second timer running at the same moment skips this row instead of sending it twice.
// A row that is no longer due (sent, cancelled, opted out, disconnected) is skipped untouched.
export async function deliverMessage(id: number, send: (message: QueuedMessage) => Promise<void>): Promise<DeliveryResult> {
  const connection = await getConnection();
  try {
    // Lock the queue row alone (no joins), so the lock is as simple as Oracle allows
    const locked = await connection.execute(
      `SELECT retry_count FROM notification_queue WHERE id = :id AND status = 'pending' FOR UPDATE SKIP LOCKED`,
      { id }
    );
    const lockedRow = (locked.rows as unknown[][])[0];
    if (!lockedRow) return "skipped";
    const retryCount = Number(lockedRow[0]);

    const details = await connection.execute(
      `SELECT q.message_type, q.order_id, TO_CHAR(q.created_at, 'YYYY-MM-DD HH24:MI'),
              u.name, u.discord_user_id, u.notify_opt_in, o.total
       FROM notification_queue q
       JOIN users u ON u.id = q.user_id
       LEFT JOIN orders o ON o.id = q.order_id
       WHERE q.id = :id`,
      { id }
    );
    const [type, orderId, createdAt, name, discordUserId, optIn, total] = (details.rows as unknown[][])[0];
    if (Number(optIn) !== 1 || discordUserId === null) return "skipped"; // closing without commit releases the lock

    const message: QueuedMessage = {
      id,
      type: String(type),
      orderId: orderId === null ? null : Number(orderId),
      orderTotal: total === null ? null : Number(total),
      createdAt: String(createdAt),
      firstName: String(name).trim().split(/\s+/)[0],
      discordUserId: String(discordUserId),
    };

    let outcome: DeliveryResult;
    try {
      await send(message);
      await connection.execute(
        `UPDATE notification_queue SET status = 'sent', sent_at = SYSDATE, last_attempt_at = SYSDATE, last_error = NULL
         WHERE id = :id`,
        { id }
      );
      outcome = "sent";
    } catch (err) {
      // NFR8: up to 3 retries; the failure after the third retry is permanent
      const retries = retryCount;
      outcome = retries < NOTIFY_MAX_RETRIES ? "retry" : "failed";
      await connection.execute(
        `UPDATE notification_queue
         SET retry_count = :retries, status = :newStatus, last_attempt_at = SYSDATE, last_error = :lastError
         WHERE id = :id`,
        {
          retries: outcome === "retry" ? retries + 1 : retries,
          newStatus: outcome === "retry" ? "pending" : "failed",
          lastError: String((err as Error)?.message ?? err).slice(0, 400),
          id,
        }
      );
    }
    await connection.commit();
    return outcome;
  } finally {
    await connection.close();
  }
}
