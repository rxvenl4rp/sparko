// Helpers for scoping database access to one user via Postgres row-level security.
//
// The app must run each request's queries inside a transaction that has set
// app.current_user_id to the authenticated user's id. Nothing else is needed:
// the RLS policies in migration 0002 do the enforcement.

/** The SQL that binds a connection/transaction to one user. SET LOCAL so it
 *  lasts only for the current transaction. */
export function setCurrentUserSql(userId: string): string {
  // userId is validated as a UUID before it ever reaches here (see assertUuid).
  assertUuid(userId);
  return `SET LOCAL app.current_user_id = '${userId}';`;
}

/** The SQL to clear the binding (returns the connection to "sees nothing"). */
export const clearCurrentUserSql = `RESET app.current_user_id;`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guard against injection: a user id must be a plain UUID. */
export function assertUuid(value: string): void {
  if (!UUID_RE.test(value)) {
    throw new Error("Invalid user id: expected a UUID");
  }
}

/** A minimal transactional client (a pg PoolClient satisfies this). */
export interface TxClient {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Run `fn` inside a transaction bound to one user, so row-level security applies.
 * This is the ONLY intended way the app touches student data: it guarantees the
 * work happens in a transaction with app.current_user_id set (SET LOCAL, so it
 * cannot leak to the next transaction on a pooled connection) and never runs a
 * query in autocommit mode where the setting would not apply.
 *
 * `userId` must come from the authenticated session, never from user input — see
 * docs/database.md on the trust boundary.
 */
export async function withUser<T>(
  client: TxClient,
  userId: string,
  fn: (client: TxClient) => Promise<T>,
): Promise<T> {
  assertUuid(userId);
  await client.query("BEGIN");
  try {
    // Parameterised SET via set_config so the id is never string-interpolated.
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}
