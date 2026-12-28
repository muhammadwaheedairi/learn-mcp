// The step's promise: only admins can use admin tools, and a role change
// takes effect on the very next call. Two companies, three people:
//   Ayesha: admin of her own company
//   Bilal:  member of Ayesha's company (plus admin of his personal one)
//   Chen:   admin of a third company, unrelated
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { joinCompany, newUser, type TestUser } from "./users";

let ayesha: TestUser;
let bilal: TestUser;
let bilalInAyeshas: TestUser;
let chen: TestUser;

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  bilal = await newUser("bilal");
  bilalInAyeshas = await joinCompany(bilal, ayesha.orgId, "member");
  chen = await newUser("chen");
});

describe("list_company_members is admin only", () => {
  it("an admin sees everyone in their company, and only them", async () => {
    const reply = await callTool("list_company_members", {}, ayesha);
    const members = reply.result?.structuredContent?.members as { email: string; role: string }[];
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
    expect(members.some((m) => m.email.startsWith("chen-"))).toBe(false);
  });

  it("a member gets a clear permission error", async () => {
    const reply = await callTool("list_company_members", {}, bilalInAyeshas);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    expect(reply.result?.structuredContent).toBeUndefined();
  });

  it("the same person is an admin in their own company", async () => {
    // Bilal's role depends on which company his token is for.
    const reply = await callTool("list_company_members", {}, bilal);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent?.members).toHaveLength(1);
  });

  it("a demotion takes effect on the very next call, with the same token", async () => {
    const setRole = (role: string) =>
      env.DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`)
        .bind(role, ayesha.userId, ayesha.orgId)
        .run();
    await setRole("member");
    const demoted = await callTool("list_company_members", {}, ayesha);
    await setRole("admin");
    expect(demoted.result?.isError).toBe(true);
  });
});
