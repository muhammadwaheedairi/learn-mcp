import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

// Draft time-to-live: drafts left untouched for 24 hours are deleted by the alarm.
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const DRAFT_MAX_LINES = 25;
const DRAFT_MAX_QUANTITY = 100_000;

// UserState: per-user strongly consistent state for draft orders and rate limits.
//
// WHY THE NAME MUST COME FROM THE VERIFIED TOKEN:
// Every Durable Object name is built with tenantObjectName(ctx), which returns
// org:<orgId>:user:<userId> from the verified access token. The company and user
// come from the token's signature-checked claims, re-validated against the
// database on every request, so a tool can never reach another user's state by
// passing a crafted ID as input. If we took the user ID from tool input instead,
// a malicious caller could read or corrupt any user's drafts across any company
// by guessing IDs. The token-derived name is the boundary: one object per
// (company, user) pair, and no tool crosses it.
//
// WHAT HAPPENS WHEN THE OBJECT IS IDLE:
// Cloudflare evicts idle Durable Objects from memory after a short period of
// inactivity (saving memory and compute), while their SQLite storage and
// scheduled alarm stay persisted on disk. When the 24-hour alarm time arrives—
// even if zero requests have arrived—Cloudflare wakes the object up just to run
// alarm(), deletes the stale draft, and puts the object back to sleep. If a
// draft is edited again before 24 hours, setAlarm() overwrites the single alarm
// slot rather than queuing multiple alarms, so each edit pushes the alarm 24
// hours forward from the latest change.
export class UserState extends DurableObject<Env> {
  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  // Initialize SQLite tables on first access. blockConcurrencyWhile guarantees
  // this runs once before any other method, even if many requests arrive at once.
  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.initialized) return;

      // draft_order: one row per draft (customer_email, lines JSON, created timestamp)
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_order (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_email TEXT NOT NULL,
          lines TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);

      // write_calls: rate limit tracking (timestamp per call)
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS write_calls (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          called_at INTEGER NOT NULL
        )
      `);

      this.initialized = true;
    });
  }

  // ping: health check RPC method, confirms the object is reachable
  async ping(): Promise<string> {
    await this.ensureInitialized();
    return "ok";
  }

  // alarm: scheduled cleanup. Deletes expired drafts (untouched for 24 hours)
  // and stale rate limit entries (older than 60 seconds). Cloudflare wakes the
  // object from sleep to run this even if no requests arrive, then puts it back
  // to sleep.
  async alarm(): Promise<void> {
    await this.ensureInitialized();
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `DELETE FROM draft_order WHERE created_at <= ?`,
      now - DRAFT_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      `DELETE FROM write_calls WHERE called_at <= ?`,
      now - 60_000,
    );
  }

  // checkAndRecordWrite: sliding-window rate limiter for write tools.
  // Returns { allowed: true, remaining } if the user can call a write tool now,
  // or { allowed: false, retryAfterSeconds } if they've hit the limit.
  async checkAndRecordWrite(): Promise<
    | { allowed: true; remaining: number }
    | { allowed: false; remaining: 0; retryAfterSeconds: number }
  > {
    await this.ensureInitialized();

    const now = Date.now();
    const windowMs = 60_000; // 1 minute
    const limit = 20;

    // Delete calls older than the window
    this.ctx.storage.sql.exec(
      `DELETE FROM write_calls WHERE called_at <= ?`,
      now - windowMs,
    );

    // Get remaining calls in the current window
    const rows = this.ctx.storage.sql
      .exec<{ called_at: number }>(
        `SELECT called_at FROM write_calls ORDER BY called_at ASC`,
      )
      .toArray();

    if (rows.length >= limit) {
      const oldest = rows[0].called_at;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    // Record this call
    this.ctx.storage.sql.exec(
      `INSERT INTO write_calls (called_at) VALUES (?)`,
      now,
    );

    return { allowed: true, remaining: limit - rows.length - 1 };
  }

  // Draft order management methods

  async addToDraft(
    sku: string,
    quantity: number,
  ): Promise<{ ok: true; version: number } | { ok: false; message: string }> {
    await this.ensureInitialized();

    const rows = this.ctx.storage.sql
      .exec<{ id: number; customer_email: string; lines: string }>(
        `SELECT id, customer_email, lines FROM draft_order LIMIT 1`,
      )
      .toArray();

    let lines: Array<{ sku: string; quantity: number }> = [];
    let draftId: number | null = null;

    if (rows.length > 0) {
      draftId = rows[0].id;
      lines = JSON.parse(rows[0].lines);
    }

    // Add or update line with validation matching create_order limits
    const existingIndex = lines.findIndex(
      (l) => l.sku.toLowerCase() === sku.toLowerCase(),
    );
    if (existingIndex >= 0) {
      const nextQty = lines[existingIndex].quantity + quantity;
      if (nextQty > DRAFT_MAX_QUANTITY) {
        return {
          ok: false,
          message: `${sku} would reach ${nextQty} units; one line can hold at most ${DRAFT_MAX_QUANTITY}. Nothing was changed.`,
        };
      }
      lines[existingIndex].quantity = nextQty;
    } else {
      if (quantity > DRAFT_MAX_QUANTITY) {
        return {
          ok: false,
          message: `${sku} would reach ${quantity} units; one line can hold at most ${DRAFT_MAX_QUANTITY}. Nothing was changed.`,
        };
      }
      if (lines.length >= DRAFT_MAX_LINES) {
        return {
          ok: false,
          message: `A draft holds at most ${DRAFT_MAX_LINES} lines (one order's limit). Submit or clear this draft first.`,
        };
      }
      lines.push({ sku, quantity });
    }

    const linesJson = JSON.stringify(lines);
    const now = Date.now();

    if (draftId === null) {
      this.ctx.storage.sql.exec(
        `INSERT INTO draft_order (customer_email, lines, created_at) VALUES (?, ?, ?)`,
        "",
        linesJson,
        now,
      );
    } else {
      this.ctx.storage.sql.exec(
        `UPDATE draft_order SET lines = ?, created_at = ? WHERE id = ?`,
        linesJson,
        now,
        draftId,
      );
    }

    // Set alarm to delete this draft if untouched for 24 hours.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);

    return { ok: true, version: now };
  }

  async setDraftCustomer(customerEmail: string): Promise<{ version: number }> {
    await this.ensureInitialized();

    const rows = this.ctx.storage.sql
      .exec<{ id: number }>(`SELECT id FROM draft_order LIMIT 1`)
      .toArray();
    const now = Date.now();

    if (rows.length > 0) {
      const draftId = rows[0].id;
      this.ctx.storage.sql.exec(
        `UPDATE draft_order SET customer_email = ?, created_at = ? WHERE id = ?`,
        customerEmail,
        now,
        draftId,
      );
    } else {
      this.ctx.storage.sql.exec(
        `INSERT INTO draft_order (customer_email, lines, created_at) VALUES (?, ?, ?)`,
        customerEmail,
        "[]",
        now,
      );
    }

    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);

    return { version: now };
  }

  async viewDraft(): Promise<{
    customer_email: string;
    lines: Array<{ sku: string; quantity: number }>;
    version: number;
  } | null> {
    await this.ensureInitialized();

    const rows = this.ctx.storage.sql
      .exec<{ customer_email: string; lines: string; created_at: number }>(
        `SELECT customer_email, lines, created_at FROM draft_order LIMIT 1`,
      )
      .toArray();

    if (rows.length === 0) return null;

    return {
      customer_email: rows[0].customer_email,
      lines: JSON.parse(rows[0].lines),
      version: rows[0].created_at,
    };
  }

  async clearDraft(
    expectedVersion?: number,
  ): Promise<{ cleared: boolean; conflict: boolean }> {
    await this.ensureInitialized();

    if (expectedVersion !== undefined) {
      const rows = this.ctx.storage.sql
        .exec<{ created_at: number }>(
          `SELECT created_at FROM draft_order LIMIT 1`,
        )
        .toArray();

      if (rows.length === 0) {
        return { cleared: true, conflict: false };
      }

      const currentVersion = rows[0].created_at;
      if (currentVersion !== expectedVersion) {
        return { cleared: false, conflict: true };
      }
    }

    this.ctx.storage.sql.exec(`DELETE FROM draft_order`);
    await this.ctx.storage.deleteAlarm();
    return { cleared: true, conflict: false };
  }
}

// getUserState: returns the Durable Object stub for the authenticated user.
// The name is tenant-scoped (org:<orgId>:user:<userId>), so every company and
// user gets their own isolated state. The caller (company, user, role) comes
// from the verified token, never from tool input, so no tool can reach another
// user's drafts by passing a different ID.
export function getUserState(
  workerEnv: Pick<Env, "USER_STATE">,
  ctx: TenantContext,
): DurableObjectStub<UserState> {
  const name = tenantObjectName(ctx);
  const id = workerEnv.USER_STATE.idFromName(name);
  return (workerEnv.USER_STATE as DurableObjectNamespace<UserState>).get(id);
}

// enforceWriteRateLimit: checks the per-user rate limit (20 write calls per minute)
// and returns an error response if exceeded, or null if the call is allowed.
// Call this at the start of every write tool before doing any database work.
export async function enforceWriteRateLimit(
  workerEnv: Pick<Env, "USER_STATE">,
  caller: TenantContext,
): Promise<{
  content: [{ type: "text"; text: string }];
  isError: true;
} | null> {
  const stub = getUserState(workerEnv, caller);
  const res = await stub.checkAndRecordWrite();

  if (!res.allowed) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Rate limit exceeded: you have reached the maximum of 20 write calls per minute. Please wait ${res.retryAfterSeconds ?? 60} second(s) and try again.`,
        },
      ],
      isError: true as const,
    };
  }

  return null;
}
