import { describe, it, expect, vi } from "vitest";
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { getUserState, enforceWriteRateLimit } from "../src/user-state";
import type { TenantContext } from "../src/tenant";
import { callTool } from "./helpers";
import { db, insertTiny } from "./neon";
import { newUser } from "./users";

describe("Durable Objects: tenant isolation, drafts, rate limit, and alarms", () => {
  it("two users with the same userId in different companies get distinct Durable Object IDs and never share state", async () => {
    const ctxA: TenantContext = {
      orgId: "org-a",
      userId: "user-1",
      role: "member",
      tier: "shared",
    };

    const ctxB: TenantContext = {
      orgId: "org-b",
      userId: "user-1",
      role: "member",
      tier: "shared",
    };

    const stubA = getUserState(env, ctxA);
    const stubB = getUserState(env, ctxB);

    expect(stubA.id.toString()).not.toBe(stubB.id.toString());
    expect(await stubA.ping()).toBe("ok");
    expect(await stubB.ping()).toBe("ok");

    await stubA.addToDraft("SKU-A1", 2);
    expect(await stubB.viewDraft()).toBeNull();
  });

  it("persists draft lines across calls, accumulates quantities, and enforces optimistic concurrency on clearDraft", async () => {
    const ctx: TenantContext = {
      orgId: "org-draft-test",
      userId: "user-draft-1",
      role: "member",
      tier: "shared",
    };

    const stub = getUserState(env, ctx);
    expect(await stub.viewDraft()).toBeNull();

    // Add initial item and increment same SKU (case-insensitive)
    await stub.addToDraft("WIDGET-01", 3);
    await stub.addToDraft("widget-01", 2);
    await stub.addToDraft("GADGET-02", 1);

    const draft = await stub.viewDraft();
    expect(draft).not.toBeNull();
    expect(draft!.lines).toEqual([
      { sku: "WIDGET-01", quantity: 5 },
      { sku: "GADGET-02", quantity: 1 },
    ]);

    const staleVersion = draft!.version;

    // Updating customer bumps version; clearing with stale version must report conflict
    await new Promise((r) => setTimeout(r, 5));
    const { version: latestVersion } =
      await stub.setDraftCustomer("buyer@example.com");

    const conflictRes = await stub.clearDraft(staleVersion);
    expect(conflictRes).toEqual({ cleared: false, conflict: true });
    expect(await stub.viewDraft()).not.toBeNull();

    // Clearing with latest version succeeds
    const okRes = await stub.clearDraft(latestVersion);
    expect(okRes).toEqual({ cleared: true, conflict: false });
    expect(await stub.viewDraft()).toBeNull();
  });

  it("enforces at most 20 write calls per user per minute and returns a recoverable error on the 21st call", async () => {
    const ctxUser1: TenantContext = {
      orgId: "org-ratelimit",
      userId: "user-rl-1",
      role: "member",
      tier: "shared",
    };

    const ctxUser2: TenantContext = {
      orgId: "org-ratelimit",
      userId: "user-rl-2",
      role: "member",
      tier: "shared",
    };

    // First 20 write calls pass
    for (let i = 0; i < 20; i++) {
      const err = await enforceWriteRateLimit(env, ctxUser1);
      expect(err).toBeNull();
    }

    // 21st call in the same minute is blocked with retry guidance
    const blocked = await enforceWriteRateLimit(env, ctxUser1);
    expect(blocked).not.toBeNull();
    expect(blocked!.isError).toBe(true);
    expect(blocked!.content[0].text).toMatch(/Rate limit exceeded/i);
    expect(blocked!.content[0].text).toMatch(/second\(s\)/i);

    // Another user in the same company is unaffected
    expect(await enforceWriteRateLimit(env, ctxUser2)).toBeNull();
  });

  it("clears an untouched draft when its 24-hour alarm fires", async () => {
    vi.useFakeTimers();
    try {
      const ctx: TenantContext = {
        orgId: "org-alarm",
        userId: "user-alarm-1",
        role: "member",
        tier: "shared",
      };

      const stub = getUserState(env, ctx);
      await stub.clearDraft();
      await stub.addToDraft("ALARM-SKU", 4);
      expect(await stub.viewDraft()).not.toBeNull();

      // Advance clock past the 24-hour TTL and trigger the scheduled alarm
      vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1000);
      const ran = await runDurableObjectAlarm(stub);
      expect(ran).toBe(true);

      // Draft should now be deleted
      expect(await stub.viewDraft()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("submits a draft via MCP tools, saves the order in Neon, and clears the draft only on success", async () => {
    const user = await newUser("draft-e2e");
    await db((c) => insertTiny(c, user.orgId));

    // 1. Add lines via add_to_draft across two calls
    const add1 = await callTool(
      "add_to_draft",
      { sku: "GAD-1", quantity: 2 },
      user,
    );
    expect(add1.result?.isError).not.toBe(true);

    const add2 = await callTool(
      "add_to_draft",
      { sku: "GAD-1", quantity: 1 },
      user,
    );
    expect(add2.result?.isError).not.toBe(true);

    // 2. Verify view_draft shows 3 × GAD-1
    const view1 = await callTool("view_draft", {}, user);
    expect(view1.result?.isError).not.toBe(true);
    const draftBefore = (
      view1.result!.structuredContent as unknown as {
        draft: { lines: Array<{ sku: string; quantity: number }> } | null;
      }
    ).draft;
    expect(draftBefore?.lines).toEqual([{ sku: "GAD-1", quantity: 3 }]);

    // 3. Submitting with an invalid customer fails and preserves the draft
    const badSubmit = await callTool(
      "submit_draft",
      { customer_email: "missing@tiny.example" },
      user,
    );
    expect(badSubmit.result?.isError).toBe(true);

    const viewAfterFail = await callTool("view_draft", {}, user);
    const draftStillThere = (
      viewAfterFail.result!.structuredContent as unknown as {
        draft: { lines: Array<{ sku: string; quantity: number }> } | null;
      }
    ).draft;
    expect(draftStillThere?.lines).toEqual([{ sku: "GAD-1", quantity: 3 }]);

    // 4. Submitting with valid customer creates the order in Neon (3 × 50.00 = 150.00) and clears the draft
    const goodSubmit = await callTool(
      "submit_draft",
      { customer_email: "zed@tiny.example" },
      user,
    );
    expect(goodSubmit.result?.isError).not.toBe(true);
    const created = goodSubmit.result!.structuredContent as unknown as {
      order_number: string;
      total: string;
      line_count: number;
    };
    expect(created.total).toBe("150.00");
    expect(created.line_count).toBe(1);

    const viewAfterSuccess = await callTool("view_draft", {}, user);
    const draftAfter = (
      viewAfterSuccess.result!.structuredContent as unknown as {
        draft: unknown;
      }
    ).draft;
    expect(draftAfter).toBeNull();
  });
  it("enforces the 20/min limit under truly simultaneous calls (Promise.all) without race conditions", async () => {
    const ctxBurst: TenantContext = {
      orgId: "org-simultaneous",
      userId: "user-burst-1",
      role: "member",
      tier: "shared",
    };

    // Fire 25 write rate-limit checks at the exact same instant
    const results = await Promise.all(
      Array.from({ length: 25 }, () => enforceWriteRateLimit(env, ctxBurst)),
    );

    const allowedCount = results.filter((r) => r === null).length;
    const blockedCount = results.filter((r) => r !== null).length;

    expect(allowedCount).toBe(20);
    expect(blockedCount).toBe(5);
  });
});
