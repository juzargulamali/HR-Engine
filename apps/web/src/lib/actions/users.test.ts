import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/email-link", () => ({ createEmailLinkClient: vi.fn() }));

import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createEmailLinkClient } from "@/lib/supabase/email-link";
import { inviteUser, resendInvite, deleteUserAccount } from "./users";
import { adminSendPasswordReset } from "./account-status";

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";
const session = (grants: { role: string; companyId: string | null; countryCode: string | null }[]) =>
  ({ userId: ADMIN_ID, email: "admin@enginious.ae", fullName: "Admin", grants, employeeId: null }) as never;
const SYS_ADMIN = session([{ role: "sys_admin", companyId: null, countryCode: null }]);

// Everyone who is not a System Administrator, including people who hold other powerful roles.
const NOT_SYS_ADMIN: [string, ReturnType<typeof session> | null][] = [
  ["nobody signed in", null],
  ["a person with no role", session([])],
  ["an HR Admin", session([{ role: "hr_admin", companyId: "33333333-3333-4333-8333-333333333333", countryCode: null }])],
  ["a CEO", session([{ role: "ceo", companyId: "33333333-3333-4333-8333-333333333333", countryCode: null }])],
  ["a Finance person", session([{ role: "finance", companyId: "33333333-3333-4333-8333-333333333333", countryCode: null }])],
];

function inviteForm(email = "new.person@example.invalid", fullName = "New Person") {
  const f = new FormData();
  f.set("email", email);
  f.set("fullName", fullName);
  return f;
}

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

describe.each(NOT_SYS_ADMIN)("account actions are refused for %s, and reach no service", (_label, who) => {
  it("inviteUser, resendInvite, deleteUserAccount and adminSendPasswordReset", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(who);
    expect((await inviteUser({ error: null }, inviteForm())).error).toMatch(/Only a Sys Admin/);
    expect((await resendInvite("someone@example.invalid")).error).toMatch(/Only a Sys Admin/);
    expect((await deleteUserAccount(TARGET_ID)).error).toMatch(/Only a Sys Admin/);
    expect((await adminSendPasswordReset(TARGET_ID)).error).toMatch(/Only a System Administrator/);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(createEmailLinkClient).not.toHaveBeenCalled();
  });
});

describe("inviteUser", () => {
  it("invites by e-mail with the set-password page as the destination and records nothing else itself", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://hr.example.test/";
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    const inviteUserByEmail = vi.fn().mockResolvedValue({ error: null });
    vi.mocked(createAdminClient).mockReturnValue({ auth: { admin: { inviteUserByEmail } } } as never);
    expect(await inviteUser({ error: null }, inviteForm())).toEqual({ error: null });
    expect(inviteUserByEmail).toHaveBeenCalledWith("new.person@example.invalid", { data: { full_name: "New Person" }, redirectTo: "https://hr.example.test/set-password" });
  });

  it("refuses a malformed address or a missing name before calling the service", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    expect((await inviteUser({ error: null }, inviteForm("not-an-address"))).error).toBeTruthy();
    expect((await inviteUser({ error: null }, inviteForm("a@example.invalid", ""))).error).toMatch(/Name is required/);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("points an existing address at 'Resend invite' instead of showing the raw message", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    const inviteUserByEmail = vi.fn().mockResolvedValue({ error: { message: "A user with this email address has already been registered" } });
    vi.mocked(createAdminClient).mockReturnValue({ auth: { admin: { inviteUserByEmail } } } as never);
    expect((await inviteUser({ error: null }, inviteForm())).error).toMatch(/already has an account.*Resend invite/);
  });
});

describe("resendInvite and adminSendPasswordReset", () => {
  function userClient(profile: { id?: string; email?: string } | null, resetError: { message: string } | null = null) {
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const resetPasswordForEmail = vi.fn().mockResolvedValue({ error: resetError });
    const maybeSingle = vi.fn().mockResolvedValue({ data: profile });
    // The session client must never send the e-mail: a link it asks for can only be completed in the administrator's own browser.
    const sessionReset = vi.fn().mockResolvedValue({ error: null });
    const client = { rpc, auth: { resetPasswordForEmail: sessionReset }, from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })) };
    vi.mocked(createClient).mockResolvedValue(client as never);
    vi.mocked(createEmailLinkClient).mockReturnValue({ auth: { resetPasswordForEmail } } as never);
    return { rpc, resetPasswordForEmail, sessionReset, from: client.from };
  }

  it("resend sends the reset-style e-mail to /set-password and logs invitation_resent against the account", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://hr.example.test";
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    const c = userClient({ id: TARGET_ID });
    expect(await resendInvite("invited@example.invalid")).toEqual({ error: null });
    expect(c.resetPasswordForEmail).toHaveBeenCalledWith("invited@example.invalid", { redirectTo: "https://hr.example.test/set-password" });
    expect(c.sessionReset).not.toHaveBeenCalled();
    expect(c.rpc).toHaveBeenCalledWith("log_security_event", { p_action: "invitation_resent", p_target_user_id: TARGET_ID });
  });

  it("resend refuses a malformed address and does not log when the e-mail failed", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    expect((await resendInvite("nope")).error).toBe("Invalid email.");
    const c = userClient({ id: TARGET_ID }, { message: "smtp down" });
    expect((await resendInvite("invited@example.invalid")).error).toBe("That couldn’t be completed. Reload and check before trying again.") /* a raw mail error is never shown */;
    expect(c.rpc).not.toHaveBeenCalled();
  });

  it("admin reset re-reads the address from the account (never trusts the caller), goes to /reset-password and logs it", async () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://hr.example.test";
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    const c = userClient({ email: "real.address@example.invalid" });
    expect(await adminSendPasswordReset(TARGET_ID)).toEqual({ error: null });
    expect(c.resetPasswordForEmail).toHaveBeenCalledWith("real.address@example.invalid", { redirectTo: "https://hr.example.test/reset-password" });
    expect(c.sessionReset).not.toHaveBeenCalled();
    expect(c.rpc).toHaveBeenCalledWith("log_security_event", { p_action: "password_reset_sent_by_admin", p_target_user_id: TARGET_ID });
  });

  it("admin reset refuses a malformed account id and an unknown account without sending anything", async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
    expect((await adminSendPasswordReset("not-a-uuid")).error).toBe("Invalid account.");
    const c = userClient(null);
    expect((await adminSendPasswordReset(TARGET_ID)).error).toBe("Account not found.");
    expect(c.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});

describe("deleteUserAccount", () => {
  // A small stateful stand-in for the service client: real rows, real filters, and switches for each way a call can fail.
  type Row = Record<string, unknown>;
  function world(opts: { employees?: Row[]; roles?: Row[]; protectedUser?: boolean; blockers?: string[]; deleteError?: string | null; deleteThrows?: boolean; userStays?: boolean; lookup?: "ok" | "gone" | "fails"; throwWrite?: (table: string) => boolean; ledgerUnreadable?: boolean; offsetStamps?: boolean; commitBeforeThrow?: boolean; beforeWrite?: (state: { roles: Row[]; employees: Row[] }, table: string) => void; failWrite?: (table: string, values: Row) => boolean; readbackFailsAfterRelink?: boolean } = {}) {
    const state = { employees: opts.employees ?? [{ id: "e1", user_id: TARGET_ID }], roles: opts.roles ?? [{ id: "r1", user_id: TARGET_ID, revoked_at: null }, { id: "r2", user_id: TARGET_ID, revoked_at: null }], authHasUser: true, relinked: false };
    class Q {
      private filters: ((r: Row) => boolean)[] = []; private mode: "select" | "update" = "select"; private values: Row = {}; private returning = false;
      constructor(private table: "employees" | "user_roles") {}
      select(_c?: string) { if (this.mode === "update") this.returning = true; return this; }
      update(v: Row) { this.mode = "update"; this.values = v; return this; }
      eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
      is(c: string, v: null) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
      in(c: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
      then(res: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) {
        if (this.mode === "update") opts.beforeWrite?.(state, this.table);
        const rows = (this.table === "employees" ? state.employees : state.roles).filter((r) => this.filters.every((f) => f(r)));
        if (this.mode === "update") {
          if (opts.throwWrite?.(this.table) && (this.values.user_id === null || typeof this.values.revoked_at === "string")) {
            if (opts.commitBeforeThrow) for (const r of rows) Object.assign(r, this.values);
            throw new Error("socket hang up");
          }
          if (opts.failWrite?.(this.table, this.values)) return res({ data: null, error: { message: "write refused" } });
          for (const r of rows) Object.assign(r, this.values);
        }
        if (opts.readbackFailsAfterRelink && state.relinked && this.mode === "select" && this.table === "employees") return res({ data: null, error: { message: "read failed" } });
        const shown = (r: Row) => (opts.offsetStamps && this.table === "user_roles" && typeof r.revoked_at === "string" ? { ...r, revoked_at: r.revoked_at.replace(/Z$/, "+00:00") } : { ...r });   // the same instant, another spelling
        return res({ data: this.mode === "update" && !this.returning ? null : rows.map(shown), error: null });
      }
    }
    const ledger = new Map<string, string[]>();   // the database's record of which employee rows an attempt unlinked (account_unlink_ledger)
    const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
      const token = String(args?.p_token ?? "");
      if (name === "is_protected_founder") return { data: opts.protectedUser ?? false, error: null };
      if (name === "account_unlink_employees") {
        opts.beforeWrite?.(state, "employees");
        const rows = state.employees.filter((e) => (args!.p_ids as string[]).includes(e.id as string) && e.user_id === args!.p_user);
        if (opts.throwWrite?.("employees")) {
          if (opts.commitBeforeThrow) { for (const r of rows) r.user_id = null; ledger.set(token, rows.map((r) => r.id as string)); }
          throw new Error("socket hang up");
        }
        if (opts.failWrite?.("employees", { user_id: null })) return { data: null, error: { message: "write refused" } };
        for (const r of rows) r.user_id = null;
        ledger.set(token, rows.map((r) => r.id as string));
        return { data: ledger.get(token) ?? [], error: null };
      }
      if (name === "account_unlinked_by") return opts.ledgerUnreadable ? { data: null, error: { message: "could not read" } } : { data: ledger.get(token) ?? [], error: null };
      if (name === "account_relink_employees") {
        state.relinked = true;
        if (opts.failWrite?.("employees", { user_id: args!.p_user })) return { data: null, error: { message: "write refused" } };
        const back: string[] = [];
        for (const id of ledger.get(token) ?? []) { const r = state.employees.find((e) => e.id === id)!; if (r.user_id === null) { r.user_id = args!.p_user; back.push(id); } }
        ledger.delete(token); return { data: back, error: null };
      }
      if (name === "account_unlink_forget") { ledger.delete(token); return { data: null, error: null }; }
      return { data: opts.blockers ?? [], error: null };
    });
    const deleteUser = vi.fn(async () => {
      if (opts.deleteThrows) throw new Error("socket hang up");
      if (opts.deleteError) { if (!opts.userStays) state.authHasUser = false; return { error: { message: opts.deleteError } }; }
      state.authHasUser = false; return { error: null };
    });
    const getUserById = vi.fn(async () => (opts.lookup === "fails" ? { data: { user: null }, error: { message: "gateway timeout" } } : state.authHasUser && opts.lookup !== "gone" ? { data: { user: { id: TARGET_ID } }, error: null } : { data: { user: null }, error: { message: "User not found" } }));
    vi.mocked(createAdminClient).mockReturnValue({ from: (t: "employees" | "user_roles") => new Q(t), rpc, auth: { admin: { deleteUser, getUserById } } } as never);
    return { state, rpc, deleteUser, getUserById };
  }
  const asAdmin = () => vi.mocked(getCurrentSession).mockResolvedValue(SYS_ADMIN);
  const links = (w: ReturnType<typeof world>) => w.state.employees.filter((e) => e.user_id === TARGET_ID).length;
  const activeRoles = (w: ReturnType<typeof world>) => w.state.roles.filter((r) => r.revoked_at === null).length;

  it("ordinary success: the link is cleared, the roles are ended, the login is deleted", async () => {
    asAdmin(); const w = world({ deleteError: null });
    expect(await deleteUserAccount(TARGET_ID)).toEqual({ error: null });
    expect(w.deleteUser).toHaveBeenCalledWith(TARGET_ID); expect(links(w)).toBe(0); expect(activeRoles(w)).toBe(0);
  });
  it("a protected CEO or CTO account is refused before anything is touched", async () => {
    asAdmin(); const w = world({ protectedUser: true });
    expect((await deleteUserAccount(TARGET_ID)).error).toMatch(/CEO or CTO account.*cannot be deleted here.*Nothing was changed/);
    expect(w.deleteUser).not.toHaveBeenCalled(); expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("closeout: a person appointed as a country CEO or CTO cannot be deleted (it would end the appointment indirectly); nothing is touched", async () => {
    asAdmin(); const w = world({ roles: [{ id: "r1", user_id: TARGET_ID, revoked_at: null, role: "ceo", company_id: "c1" }, { id: "r2", user_id: TARGET_ID, revoked_at: null, role: "hr_admin" }] });
    expect((await deleteUserAccount(TARGET_ID)).error).toMatch(/appointed as a country CEO or CTO.*Nothing was changed.*Deactivate keeps the appointment/s);
    expect(w.deleteUser).not.toHaveBeenCalled(); expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("the last active System Administrator (or another blocker) is refused before anything is touched", async () => {
    asAdmin(); const w = world({ blockers: ["Can't deactivate the last active System Administrator — the system would have nobody left"] });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/Can't delete the last active System Administrator.*Nothing was changed/); expect(w.deleteUser).not.toHaveBeenCalled(); expect(activeRoles(w)).toBe(2);
  });
  it("historical records: nothing is changed, access is NOT left ended as a shortcut, and the explicit Deactivate action is offered", async () => {
    asAdmin(); const w = world({ deleteError: "update or delete on table users violates foreign key constraint", userStays: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/historical records.*Nothing was changed.*use Deactivate/s);
    expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("service refusal: the exact link and roles are put back and verified", async () => {
    asAdmin(); const w = world({ deleteError: "service unavailable", userStays: true });
    expect((await deleteUserAccount(TARGET_ID)).error).toMatch(/could not be deleted\. Nothing was changed/);
    expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("a thrown error while the login still exists restores everything", async () => {
    asAdmin(); const w = world({ deleteThrows: true });
    expect((await deleteUserAccount(TARGET_ID)).error).toMatch(/could not be deleted\. Nothing was changed/);
    expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("a thrown error after the login was in fact deleted is reconciled as a success", async () => {
    asAdmin(); world({ deleteThrows: true, lookup: "gone" });
    expect(await deleteUserAccount(TARGET_ID)).toEqual({ error: null });
  });
  it("an outcome that cannot be confirmed re-enables nothing and says what is detached", async () => {
    asAdmin(); const w = world({ deleteThrows: true, lookup: "fails" });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/could not be confirmed.*remain ended.*detached.*Nothing was re-enabled/s);
    expect(links(w)).toBe(0); expect(activeRoles(w)).toBe(0);
  });
  it("failed recovery is reported honestly with the practical action, and never claims nothing changed", async () => {
    asAdmin(); const w = world({ deleteError: "service unavailable", userStays: true, failWrite: (_t, v) => v.user_id === TARGET_ID || v.revoked_at === null });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).not.toMatch(/Nothing was changed/);
    expect(r.error).toMatch(/putting things back failed.*Still detached by this attempt: 1 employee link and 2 roles.*re-link the employee record/s);
    expect(links(w)).toBe(0);
  });
  it("a role ended by someone else while the call ran is never re-enabled by the recovery", async () => {
    asAdmin(); const w = world({ deleteError: "service unavailable", userStays: true });
    w.deleteUser.mockImplementationOnce(async () => { w.state.roles[1]!.revoked_at = "2030-01-01T00:00:00.000Z"; return { error: { message: "service unavailable" } }; });   // r2 was ended by another administrator in the meantime (its stamp differs from this call's)
    await deleteUserAccount(TARGET_ID);
    expect(w.state.roles.find((r) => r.id === "r1")!.revoked_at).toBeNull();
    expect(w.state.roles.find((r) => r.id === "r2")!.revoked_at).toBe("2030-01-01T00:00:00.000Z");
  });
  it("FOUND-07: a role update that THROWS after the link was cleared puts the link back and leaves the login with its roles", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "user_roles" });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/Ending their roles did not answer\. Nothing was changed/);
    expect(w.deleteUser).not.toHaveBeenCalled(); expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("FOUND-07: a link update that throws, or whose reply is lost AFTER it committed, is reconciled by reading the real state", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "employees", commitBeforeThrow: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/employee link change did not answer\. Nothing was changed/);
    expect(w.deleteUser).not.toHaveBeenCalled(); expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2);
  });
  it("FOUND-07: a role update whose reply is lost after it committed is detected and undone, with the link restored", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "user_roles", commitBeforeThrow: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/Ending their roles did not answer\. Nothing was changed/);
    expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2); expect(w.deleteUser).not.toHaveBeenCalled();
  });
  it("FOUND-07: if putting back also fails after a thrown write, the message says what is still detached and never claims nothing changed", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "user_roles", failWrite: (_t, v) => v.user_id === TARGET_ID });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).not.toMatch(/Nothing was changed/); expect(r.error).toMatch(/putting things back could not be fully confirmed.*Still detached by this attempt: 1 employee link/s);
    expect(links(w)).toBe(0); expect(w.deleteUser).not.toHaveBeenCalled();
  });
  const clearedByOther = (state: { employees: Row[] }, table: string) => { if (table === "employees") state.employees[0]!.user_id = null; };
  it("FOUND-07 (targeted QA): another administrator unlinked the employee first and this attempt's unlink THROWS before commit: their empty link is kept, nothing is re-attached, roles untouched", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "employees", beforeWrite: clearedByOther });
    const r = await deleteUserAccount(TARGET_ID);
    expect(links(w), "the other administrator's decision stands").toBe(0);
    expect(w.state.employees[0]!.user_id).toBeNull();
    expect(activeRoles(w)).toBe(2); expect(w.deleteUser).not.toHaveBeenCalled();
    expect(r.error).not.toMatch(/Nothing was changed|as they were/);
    expect(r.error).toMatch(/employee link|Reload|check/i);
  });
  it("FOUND-07 (targeted QA): the same, but the reply is lost after the unlink matched ZERO rows", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "employees", commitBeforeThrow: true, beforeWrite: clearedByOther });
    const r = await deleteUserAccount(TARGET_ID);
    expect(links(w)).toBe(0); expect(w.state.employees[0]!.user_id).toBeNull(); expect(activeRoles(w)).toBe(2);
    expect(r.error).not.toMatch(/Nothing was changed|as they were/); expect(w.deleteUser).not.toHaveBeenCalled();
  });
  it("FOUND-07 (targeted QA): the same, but the unlink RETURNS an error", async () => {
    asAdmin(); const w = world({ failWrite: (t, v) => t === "employees" && v.user_id === null, beforeWrite: clearedByOther });
    const r = await deleteUserAccount(TARGET_ID);
    expect(links(w)).toBe(0); expect(w.state.employees[0]!.user_id).toBeNull(); expect(activeRoles(w)).toBe(2);
    expect(r.error).not.toMatch(/Nothing was changed|as they were/); expect(w.deleteUser).not.toHaveBeenCalled();
  });
  it("FOUND-07 (targeted QA): when the record of what this attempt unlinked cannot be read after a lost reply, nothing is re-attached and the message says what to check", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "employees", commitBeforeThrow: true, ledgerUnreadable: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(w.state.employees[0]!.user_id).toBeNull();                         // never re-attached on a guess
    expect(activeRoles(w)).toBe(2); expect(w.deleteUser).not.toHaveBeenCalled();
    expect(r.error).toMatch(/could not be confirmed.*no link was re-attached.*check the employee link/is);
    expect(r.error).not.toMatch(/Nothing was changed|as they were/);
  });
  it("FOUND-07: a relink that succeeded but whose readback fails says the link could not be confirmed and to reload, never that nothing changed or that no link was restored", async () => {
    asAdmin(); const w = world({ deleteError: "update or delete on table users violates foreign key constraint", userStays: true, readbackFailsAfterRelink: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(links(w), "the relink really happened").toBe(1);
    expect(r.error).toMatch(/link could not be confirmed afterwards/);
    expect(r.error).toMatch(/Reload this person's page.*before you take any other action/);
    expect(r.error).not.toMatch(/Nothing was changed|as they were|no link was re-attached|could not be deleted \(.*\) and putting things back failed\. Whether this attempt/);
    expect(r.error).not.toMatch(/Whether this attempt detached/);   // that wording is for an unreadable attempt record
  });
  const show = (label: string, w: ReturnType<typeof world>, r: { error: string | null }) => (process.env.OUTCOME_FILE ? (line: string) => appendFileSync(process.env.OUTCOME_FILE!, line + "\n") : console.info)(JSON.stringify({ label, employeeUserIds: w.state.employees.map((e) => e.user_id === TARGET_ID ? "original login" : e.user_id), activeRoles: w.state.roles.filter((x) => x.revoked_at === null).length, message: r.error }));
  const HISTORICAL = "update or delete on table users violates foreign key constraint";
  const refuseRestore = (t: string, v: Row) => t === "user_roles" && v.revoked_at === null;
  const ended = (w: ReturnType<typeof world>) => w.state.roles.filter((r) => r.revoked_at !== null).length;
  it("FOUND-07 (recovery): a historical refusal whose restore of the roles is refused, read back with the same instants spelled +00:00, reports both roles as still ended with a next step", async () => {
    asAdmin(); const w = world({ deleteError: HISTORICAL, userStays: true, failWrite: refuseRestore, offsetStamps: true });
    const r = await deleteUserAccount(TARGET_ID);
    show("offset-stamps", w, r);
    expect(activeRoles(w)).toBe(0); expect(links(w)).toBe(1);
    expect(r.error).not.toMatch(/Nothing was changed/);
    expect(r.error).toMatch(/Still detached by this attempt: 2 roles/); expect(r.error).toMatch(/grant those roles again/);
  });
  it("FOUND-07 (recovery) controls: all restored says nothing was changed; a colleague's ended role is never reactivated; the spelling does not widen what is written", async () => {
    asAdmin();
    const ok = world({ deleteError: HISTORICAL, userStays: true, offsetStamps: true });
    const r2 = await deleteUserAccount(TARGET_ID);
    expect(activeRoles(ok)).toBe(2); expect(links(ok)).toBe(1); expect(r2.error).toMatch(/historical records.*Nothing was changed/s);
    const other = world({ deleteError: HISTORICAL, userStays: true, offsetStamps: true, beforeWrite: (s, table) => { if (table === "user_roles" && s.roles[1]!.revoked_at === null) s.roles[1]!.revoked_at = "2030-01-01T00:00:00.000Z"; } });
    const r3 = await deleteUserAccount(TARGET_ID);
    expect(other.state.roles.find((x) => x.id === "r2")!.revoked_at).toBe("2030-01-01T00:00:00.000Z");
    expect(r3.error).toBeTruthy();
  });
  it("FOUND-07 (recovery): after the unlink, another administrator links the record to a different login; the deletion is then refused: their link stays and the message does not claim nothing changed", async () => {
    asAdmin(); const w = world({ deleteError: HISTORICAL, userStays: true, beforeWrite: (s, table) => { if (table === "user_roles" && s.employees[0]!.user_id === null) s.employees[0]!.user_id = "someone-elses-login"; } });
    const r = await deleteUserAccount(TARGET_ID);
    show("relinked-elsewhere-refused", w, r);
    expect(w.state.employees[0]!.user_id).toBe("someone-elses-login"); expect(activeRoles(w)).toBe(2);
    expect(r.error).not.toMatch(/Nothing was changed|as they were/);
    expect(r.error).toMatch(/employee link.*left exactly as/is); expect(r.error).not.toMatch(/undo|reverse|re-link/i);
  });
  it("FOUND-07 (recovery): the same when the roles step throws instead of the deletion being refused", async () => {
    asAdmin(); const w = world({ throwWrite: (t) => t === "user_roles", beforeWrite: (s, table) => { if (table === "user_roles" && s.employees[0]!.user_id === null) s.employees[0]!.user_id = "someone-elses-login"; } });
    const r = await deleteUserAccount(TARGET_ID);
    show("relinked-elsewhere-roles-throw", w, r);
    expect(w.state.employees[0]!.user_id).toBe("someone-elses-login"); expect(r.error).not.toMatch(/Nothing was changed|as they were/);
  });
  it("FOUND-07 (recovery): the unlink throws before commit with no other writer: the link is untouched, and the message does not blame another administrator", async () => {
    asAdmin(); const w = world({ throwWrite: (table) => table === "employees" });
    const r = await deleteUserAccount(TARGET_ID);
    show("unlink-throws-no-writer", w, r);
    expect(links(w)).toBe(1); expect(activeRoles(w)).toBe(2); expect(w.deleteUser).not.toHaveBeenCalled();
    expect(r.error).not.toMatch(/Another administrator|someone else/i);
    expect(r.error).toMatch(/Nothing was changed/);
  });
  it("FOUND-07 (targeted QA): when this attempt really did detach the link and the reply is lost, ordinary recovery still puts it back (and only it)", async () => {
    asAdmin(); const w = world({ employees: [{ id: "e1", user_id: TARGET_ID }, { id: "e2", user_id: null }], throwWrite: (table) => table === "employees", commitBeforeThrow: true });
    const r = await deleteUserAccount(TARGET_ID);
    expect(w.state.employees.map((e) => e.user_id)).toEqual([TARGET_ID, null]); expect(activeRoles(w)).toBe(2);
    expect(r.error).toMatch(/employee link change did not answer/);
  });
  it("FOUND-07: a role another administrator ended first stops the deletion, is never re-enabled, and the rows this attempt did change are put back", async () => {
    asAdmin(); const w = world({ beforeWrite: (state, table) => { if (table === "user_roles") state.roles[1]!.revoked_at = "2030-01-01T00:00:00.000Z"; } });
    const r = await deleteUserAccount(TARGET_ID);
    expect(r.error).toMatch(/Another administrator changed.*only what this attempt changed was put back/s);
    expect(w.deleteUser).not.toHaveBeenCalled(); expect(links(w)).toBe(1);
    expect(w.state.roles.find((x) => x.id === "r1")!.revoked_at).toBeNull();
    expect(w.state.roles.find((x) => x.id === "r2")!.revoked_at).toBe("2030-01-01T00:00:00.000Z");
  });
  it("never lets a System Administrator delete their own login", async () => {
    asAdmin();
    expect((await deleteUserAccount(ADMIN_ID)).error).toMatch(/can't delete your own account/);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
