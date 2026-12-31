"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isSysAdmin, ROLES } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createEmailLinkClient } from "@/lib/supabase/email-link";
import { ALL_COMPANIES_CHOICE } from "@/lib/people-access/role-scope";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

const inviteUserSchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(1, "Name is required"),
});

/**
 * Provisioning a login is the one Phase 0 operation RLS genuinely can't
 * express — there's no row to attach a policy to until the auth user
 * exists. This is the only Server Action in the codebase that touches
 * lib/supabase/admin.ts; the `profiles` row that follows is created
 * automatically by the `handle_new_auth_user` trigger, not by this code.
 */
export async function inviteUser(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const session = await getCurrentSession();
  if (!session || !isSysAdmin(session.grants)) {
    return { error: "Only a Sys Admin can invite users." };
  }

  const parsed = inviteUserSchema.safeParse({
    email: formData.get("email"),
    fullName: formData.get("fullName"),
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const admin = createAdminClient();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  const { error } = await admin.auth.admin.inviteUserByEmail(parsed.data.email, {
    data: { full_name: parsed.data.fullName },
    // Without this, Supabase falls back to the project's dashboard "Site
    // URL" for the invite email's redirect target. /set-password is a
    // public route (see proxy.ts) built to receive it and turn the
    // one-time invite token into a real password — see
    // components/auth/password-reset-form.tsx for why that page parses the token itself
    // instead of using the Supabase browser client's automatic detection.
    ...(siteUrl ? { redirectTo: `${siteUrl.replace(/\/$/, "")}/set-password` } : {}),
  });

  if (error) {
    return {
      error: error.message.includes("already been registered")
        ? `${parsed.data.email} already has an account — use "Resend invite" next to their name below instead.`
        : plainMessage(error.message),
    };
  }

  revalidatePath("/people-access");
  return { error: null };
}

const resendInviteSchema = z.object({ email: z.string().email() });

/**
 * Supabase has no direct "resend invite" call — inviteUserByEmail errors
 * once the auth user already exists (exactly the case once someone's been
 * invited but hasn't finished setting a password). resetPasswordForEmail
 * sends the same kind of set-a-password email via the default "Reset
 * Password" template, and works regardless of whether the original invite
 * was ever completed — components/auth/password-reset-form.tsx handles either link the same
 * way, since both deliver the same access_token/refresh_token-in-URL-hash
 * shape.
 */
export async function resendInvite(email: string): Promise<{ error: string | null }> {
  const session = await getCurrentSession();
  if (!session || !isSysAdmin(session.grants)) {
    return { error: "Only a Sys Admin can resend invites." };
  }

  const parsed = resendInviteSchema.safeParse({ email });
  if (!parsed.success) {
    return { error: "Invalid email." };
  }

  const supabase = await createClient();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  // Sent with the email-link client, not the session client: see lib/supabase/email-link.ts. With the session client the link could only
  // be completed in THIS administrator's browser, so the person it was sent to always saw "invalid or has expired".
  const { error } = await createEmailLinkClient().auth.resetPasswordForEmail(parsed.data.email, {
    ...(siteUrl ? { redirectTo: `${siteUrl.replace(/\/$/, "")}/set-password` } : {}),
  });
  if (error) {
    return { error: plainMessage(error.message) };
  }

  const { data: profile } = await supabase.from("profiles").select("id").eq("email", parsed.data.email).maybeSingle();
  if (profile) {
    await supabase.rpc("log_security_event", { p_action: "invitation_resent", p_target_user_id: profile.id });
  }

  return { error: null };
}

const assignRoleSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(ROLES),
  companyId: z.string().uuid().or(z.literal(ALL_COMPANIES_CHOICE)).or(z.literal("")),
  confirmAllCompanies: z.string().optional(),
});

/**
 * Uses the normal user-scoped client: the row policies decide who may grant (a System Administrator any role; an HR Admin the Employee and
 * Line Manager roles for their own company), and the database refuses a grant to yourself and records the real grantor (HR Batch 1,
 * migration 20270126000700). What this action adds is about the SCOPE: a role for every company is granted only when the person chose
 * "All companies" on purpose and ticked the confirmation; leaving the company blank grants nothing.
 */
export async function assignRole(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = assignRoleSchema.safeParse({
    userId: formData.get("userId"),
    role: formData.get("role"),
    companyId: formData.get("companyId") ?? "",
    confirmAllCompanies: formData.get("confirmAllCompanies") ?? undefined,
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;
  if (d.companyId === "") {
    return { error: "Choose the company this role is for. To give it for every company, choose All companies and confirm. Nothing was granted." };
  }
  const allCompanies = d.companyId === ALL_COMPANIES_CHOICE;
  if (allCompanies && d.confirmAllCompanies !== "yes") {
    return { error: "Confirm that this role should apply to every company, including companies added later. Nothing was granted." };
  }

  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  if (d.userId === session.userId) {
    return { error: "You cannot give yourself a role or widen your own access. Another System Administrator must do it." };
  }
  // The global CEO and CTO posts are fixed (database rule, row 98): refused here in plain words before the database has to.
  if ((d.role === "ceo" || d.role === "cto") && allCompanies) {
    return { error: "The global CEO and CTO posts are fixed and cannot be granted here. To appoint a country CEO or CTO, choose one company. Nothing was granted." };
  }
  // A country CEO or CTO is appointed only by the CEO or CTO, from the Country appointments page (owner decision, 26 December 2026): a System Administrator cannot, so no form here offers it.
  if (d.role === "ceo" || d.role === "cto") {
    return { error: "A country CEO or CTO is appointed by the CEO or CTO, under Country appointments. A System Administrator cannot do it here. Nothing was granted." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("user_roles").insert({
    user_id: d.userId,
    role: d.role,
    company_id: allCompanies ? null : d.companyId,
  });

  if (error) {
    return { error: error.code === "23505" ? "This person already has that role for that company. Nothing was added." : plainMessage(error.message) };
  }

  revalidatePath("/people-access");
  return { error: null };
}

/**
 * The self-revocation and last-System-Administrator guards now live in the
 * database (revoke_role_grant(), see
 * supabase/migrations/20261030000000_guard_role_grant_revocation.sql) as one
 * atomic, advisory-locked operation — not here. `user_roles` has no UPDATE
 * policy at all any more, so this RPC is the only way to revoke a grant;
 * this action is just the thin client-facing wrapper around it.
 */
export async function revokeRole(roleGrantId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("revoke_role_grant", { p_role_grant_id: roleGrantId });
  revalidatePath("/people-access");
  return { error: error ? plainMessage(error.message) : null };
}

/**
 * Deleting a login (FOUND-07, Round 2).
 *
 * Order: (1) every guard BEFORE anything changes (a fixed CEO/CTO account, the last System Administrator and the other deactivation
 * blockers); (2) a snapshot of exactly what this call will change; (3) the change; (4) the deletion; (5) on any failure, the ACTUAL state is
 * read back and only what this call changed is restored, never an unrelated edit made meanwhile and never access that someone else ended.
 * A refusal about historical records is NOT turned into a deactivation: nothing is changed, and the explicit Deactivate action is offered.
 * When the outcome cannot be confirmed (a timeout), access stays ended and the message says exactly what is detached and what to do.
 */
type AdminClient = ReturnType<typeof createAdminClient>;
type Snapshot = { employeeIds: string[]; roleIds: string[]; stamp: string };

async function readState(admin: AdminClient, userId: string): Promise<{ employeeIds: string[]; activeRoleIds: string[] } | null> {
  const e = await admin.from("employees").select("id").eq("user_id", userId);
  const r = await admin.from("user_roles").select("id").eq("user_id", userId).is("revoked_at", null);
  if (e.error || r.error) return null;
  return { employeeIds: (e.data ?? []).map((x: { id: string }) => x.id), activeRoleIds: (r.data ?? []).map((x: { id: string }) => x.id) };
}

/** What this attempt unlinked, as recorded by the database in the same transaction as the unlink (account_unlink_ledger), or null when that cannot be read. */
async function unlinkedByThisAttempt(admin: AdminClient, token: string): Promise<string[] | null> {
  try {
    const got = await admin.rpc("account_unlinked_by", { p_token: token });
    if (got.error || !Array.isArray(got.data)) return null;
    return got.data as string[];
  } catch {
    return null;
  }
}

/** The database may spell the same instant differently (Z or +00:00, fewer digits); only the reading compares instants, the writes keep the exact stamp. */
function sameInstant(a: string, b: string): boolean {
  const x = Date.parse(a), y = Date.parse(b);
  return a === b || (Number.isFinite(x) && x === y);
}

type Restored = {
  /** The outcome of this attempt's employee-link change could not be confirmed, so nothing was re-attached. */
  linkUnknown: boolean;
  /** A re-link WAS requested (the attempt's record was readable) but the employee rows could not be read back afterwards, so the result is unconfirmed. Not the same as an unreadable record. */
  relinkUnconfirmed?: boolean;
  /** This attempt's own roles that are still ended although putting them back was tried. */
  missingRoles: number;
  /** The current state could not be read. */
  unknown: boolean;
  /** This attempt's own employee links that could not be put back. */
  missingLinks: number;
  /** Rows this attempt had targeted but someone else had already changed: their decision was left as it is. */
  leftAsOthersDecided: number;
};

/**
 * Puts back only what THIS attempt changed. Employee links: exactly the rows the database recorded for this attempt's token, and only while
 * their link is still empty (never a row another administrator emptied, whatever a snapshot said). Roles: only those still ended at this
 * attempt's own timestamp. When the ledger cannot be read after a failed or unanswered unlink, nothing is re-attached (`linkUnknown`).
 */
async function restoreAccount(admin: AdminClient, userId: string, token: string, linkUnknown: boolean, snap: Snapshot, targets: string[]): Promise<Restored> {
  let missingLinks = 0; let leftAsOthersDecided = 0; let linksUnread = false; let relinkRequested = false;
  let ours: string[] | null = null;
  if (!linkUnknown) {
    try {
      const mine = await unlinkedByThisAttempt(admin, token);
      if (mine === null) linkUnknown = true;
      else {
        ours = mine;
        if (mine.length > 0) {
          relinkRequested = true;
          try { await admin.rpc("account_relink_employees", { p_user: userId, p_token: token }); } catch { /* its answer proves nothing: the rows are read back below */ }
        }
      }
    } catch {
      linkUnknown = true;
    }
  }
  // What the employee rows ACTUALLY hold now decides the report, never the relink's answer (an empty answer is not proof of restoration).
  if (targets.length > 0) {
    try {
      const rows = await admin.from("employees").select("id, user_id").in("id", targets);
      if (rows.error) linksUnread = true;
      else {
        for (const e of (rows.data ?? []) as { id: string; user_id: string | null }[]) {
          if (e.user_id === userId) continue;                                   // linked as before
          if (linkUnknown || ours === null) { if (e.user_id === null) linksUnread = true; else leftAsOthersDecided += 1; continue; }
          if (ours.includes(e.id)) { if (e.user_id === null) missingLinks += 1; else leftAsOthersDecided += 1; }   // ours: not put back / re-pointed by someone since
          else leftAsOthersDecided += 1;                                         // not recorded as ours: left exactly as found
        }
      }
    } catch {
      linksUnread = true;
    }
  }
  const relinkUnconfirmed = relinkRequested && linksUnread;
  if (linksUnread) linkUnknown = true;
  try {
    if (snap.roleIds.length > 0) await admin.from("user_roles").update({ revoked_at: null }).in("id", snap.roleIds).eq("revoked_at", snap.stamp);
  } catch {
    /* verified below */
  }
  let missingRoles = 0;
  try {
    if (snap.roleIds.length > 0) {
      const rows = await admin.from("user_roles").select("id, revoked_at").in("id", snap.roleIds);
      if (rows.error) return { linkUnknown, relinkUnconfirmed, missingRoles: 0, unknown: true, missingLinks, leftAsOthersDecided };
      for (const r of (rows.data ?? []) as { id: string; revoked_at: string | null }[]) {
        if (r.revoked_at !== null && sameInstant(r.revoked_at, snap.stamp)) missingRoles += 1;
        else if (r.revoked_at !== null) leftAsOthersDecided += 1;
      }
    }
  } catch {
    return { linkUnknown, relinkUnconfirmed, missingRoles: 0, unknown: true, missingLinks, leftAsOthersDecided };
  }
  return { linkUnknown, relinkUnconfirmed, missingRoles, unknown: false, missingLinks, leftAsOthersDecided };
}

const DEACTIVATE_HINT = "If this person should no longer sign in, use Deactivate on their account: it ends access and keeps every record.";

export async function deleteUserAccount(userId: string): Promise<{ error: string | null }> {
  const session = await getCurrentSession();
  if (!session || !isSysAdmin(session.grants)) {
    return { error: "Only a Sys Admin can delete users." };
  }
  if (userId === session.userId) {
    return { error: "You can't delete your own account." };
  }
  const admin = createAdminClient();
  try {
    return await deleteFlow(admin, userId);
  } catch (e) {
    // Nothing before the first change throws past here; a throw after it is handled inside deleteFlow. This is the last net.
    return { error: "The deletion stopped unexpectedly. Reload this page to see the person’s current state before trying again." };
  }
}

async function deleteFlow(admin: AdminClient, userId: string): Promise<{ error: string | null }> {
  // 1. Guards before any change.
  const fixed = await admin.rpc("is_protected_founder", { p_user: userId });
  if (fixed.error) return { error: "Could not check whether this is a protected account, so nothing was changed. Try again." };
  if (fixed.data === true) {
    return { error: "This is a CEO or CTO account. These accounts are fixed and cannot be deleted here. Nothing was changed." };
  }
  const blockers = await admin.rpc("account_deactivation_blockers", { p_user_id: userId });
  if (blockers.error) return { error: "Could not check what depends on this account, so nothing was changed. Try again." };
  const first = (blockers.data as string[] | null)?.[0];
  if (first) return { error: `${first.replace(/deactivate/gi, "delete")}. Nothing was changed.` };

  // A country CEO or CTO appointment is the CEO's or CTO's to end: deleting the login would end it indirectly, so it is refused here before anything changes.
  const posts = await admin.from("user_roles").select("id").eq("user_id", userId).in("role", ["ceo", "cto"]).is("revoked_at", null);
  if (posts.error) return { error: "Could not check this person's CEO or CTO appointments, so nothing was changed. Try again." };
  if ((posts.data ?? []).length > 0) {
    return { error: "This person is appointed as a country CEO or CTO. Only the CEO or CTO can end that appointment (Country appointments); until then the account cannot be deleted. Nothing was changed. Deactivate keeps the appointment." };
  }

  // 2. Snapshot.
  const before = await readState(admin, userId);
  if (!before) return { error: "Could not read this person's current links and roles, so nothing was changed. Try again." };
  const snap: Snapshot = { employeeIds: before.employeeIds, roleIds: before.activeRoleIds, stamp: new Date().toISOString() };

  // 3. The change (the employee link has to be empty for the login to be deleted; the roles end first so access stops at once).
  //    Employee links are unlinked by a database function that records, in the same transaction, the rows it changed under this attempt's token: that record is the
  //    proof of what is ours, also after a lost reply, and the restore never touches a row it does not list. Roles use this attempt's own timestamp as the proof.
  const token = globalThis.crypto.randomUUID();
  const mine: Snapshot = { employeeIds: [], roleIds: [], stamp: snap.stamp };
  let mineLinks: string[] | null = [];                       // null: the record could not be read, so which links are ours is unknown
  let linkUnknown = false;
  const failedBeforeDelete = async (what: string, othersChanged = false): Promise<{ error: string }> => {
    const back = await restoreAccount(admin, userId, token, linkUnknown, mine, snap.employeeIds);
    if (back.unknown || back.linkUnknown || back.missingLinks > 0 || back.missingRoles > 0) return { error: partialMessage(`${what}, and putting things back could not be fully confirmed`, back) };
    if (othersChanged || back.leftAsOthersDecided > 0) {
      return { error: `${what}. Some of this person's employee links or roles were already different when this attempt reached them (changed by someone else, or not by this attempt); they were left exactly as found, and only what this attempt changed was put back. The login was not deleted. Check this person's page, then try again if you still want to delete the login.` };
    }
    return { error: `${what}. Nothing was changed: their roles and employee link are as they were. Try again.` };
  };
  const learnWhatWasUnlinked = async () => {
    mineLinks = await unlinkedByThisAttempt(admin, token);
    if (mineLinks === null) linkUnknown = true;
  };
  if (snap.employeeIds.length > 0) {
    try {
      const unlinked = await admin.rpc("account_unlink_employees", { p_user: userId, p_ids: snap.employeeIds, p_token: token });
      if (unlinked.error || !Array.isArray(unlinked.data)) { await learnWhatWasUnlinked(); return failedBeforeDelete("The employee link could not be changed"); }
      mineLinks = unlinked.data as string[];
    } catch {
      await learnWhatWasUnlinked();
      return failedBeforeDelete("The employee link change did not answer");
    }
  }
  if (snap.roleIds.length > 0) {
    try {
      const revoked = await admin.from("user_roles").update({ revoked_at: snap.stamp }).in("id", snap.roleIds).is("revoked_at", null).select("id");
      if (revoked.error) { mine.roleIds = snap.roleIds; return failedBeforeDelete("Their roles could not be ended"); }
      mine.roleIds = ((revoked.data ?? []) as { id: string }[]).map((r) => r.id);
    } catch {
      mine.roleIds = snap.roleIds;
      return failedBeforeDelete("Ending their roles did not answer");
    }
  }
  // Someone else changed a link or a role between our read and our write: their decision stands, and we say so instead of pretending.
  if (snap.employeeIds.length !== (mineLinks ?? []).length || snap.roleIds.length !== mine.roleIds.length) {
    return failedBeforeDelete("Another administrator changed this person's employee link or roles while the deletion was starting", true);
  }

  // 4. The deletion.
  let failure: { message: string } | null = null;
  try {
    const { error } = await admin.auth.admin.deleteUser(userId);
    failure = error ? { message: error.message } : null;
    if (error) console.error("[users] account deletion refused", error.message);
  } catch (e) {
    failure = { message: e instanceof Error ? e.message : "the service did not answer" };
    console.error("[users] account deletion did not answer", failure.message);
  }
  if (!failure) {
    void Promise.resolve(admin.rpc("account_unlink_forget", { p_token: token })).catch(() => undefined);   // housekeeping only
    revalidatePath("/people-access");
    return { error: null };
  }

  // 5. Failure: find out what really happened before saying anything.
  let stillThere: boolean | "unknown" = "unknown";
  try {
    const got = await admin.auth.admin.getUserById(userId);
    if (got.data?.user) stillThere = true;
    else if (got.error && /not.?found/i.test(got.error.message)) stillThere = false;
  } catch {
    stillThere = "unknown";
  }
  if (stillThere === false) {
    // The deletion did complete (the answer was lost): the work is done.
    revalidatePath("/people-access");
    return { error: null };
  }
  if (stillThere === "unknown") {
    return {
      error:
        `The deletion did not answer and its outcome could not be confirmed. Their roles remain ended and the employee link is detached, on purpose, so nobody regains access by mistake. ` +
        "Reload this page: if the person is still listed, press Delete again to finish, or use Deactivate. Nothing was re-enabled.",
    };
  }
  const back = await restoreAccount(admin, userId, token, linkUnknown, mine, snap.employeeIds);
  const historical = failure.message.toLowerCase().includes("foreign key");
  if (back.unknown || back.linkUnknown || back.missingLinks > 0 || back.missingRoles > 0) {
    return { error: partialMessage(historical ? "The login is tied to historical records and cannot be deleted, and putting things back failed" : "The account could not be deleted and putting things back failed", back) };
  }
  revalidatePath("/people-access");
  if (back.leftAsOthersDecided > 0) {
    return { error: `${historical ? "This login is tied to historical records and cannot be deleted" : "The account could not be deleted"}. Some of this person's employee links or roles were already different when this attempt reached them; they were left exactly as found, and only what this attempt changed was put back. Check this person's page. ${historical ? DEACTIVATE_HINT : ""}`.trim() };
  }
  if (historical) {
    return { error: `This login is tied to historical records (an approval or appraisal) that must stay for the audit trail, so it cannot be deleted. Nothing was changed. ${DEACTIVATE_HINT}` };
  }
  return { error: `The account could not be deleted. Nothing was changed: their roles and employee link are as they were. Try again.` };
}

function partialMessage(lead: string, back: Restored): string {
  if (back.relinkUnconfirmed) {
    const roles = back.missingRoles > 0 ? ` ${back.missingRoles} role${back.missingRoles === 1 ? " that this attempt ended is" : "s that this attempt ended are"} still ended.` : "";
    return `${lead}. This attempt asked for the employee link to be put back, but the link could not be confirmed afterwards: it may or may not be restored.${roles} Reload this person's page and check the employee link before you take any other action.`;
  }
  if (back.linkUnknown) {
    return `${lead}. Whether this attempt detached the employee link could not be confirmed, so no link was re-attached: that avoids undoing a change someone else made. Reload this person's page and check the employee link` +
      `${back.missingRoles > 0 ? `; ${back.missingRoles} role${back.missingRoles === 1 ? " that this attempt ended is" : "s that this attempt ended are"} still ended` : ""}. Nothing else was changed.`;
  }
  if (back.unknown) {
    return `${lead}, and the current state could not be read. Their employee link and roles may be detached. Reload this person's page to check, then re-link the employee record or grant the roles again, or ask the owner.`;
  }
  const parts = [back.missingLinks > 0 ? `${back.missingLinks} employee link${back.missingLinks === 1 ? "" : "s"}` : null, back.missingRoles > 0 ? `${back.missingRoles} role${back.missingRoles === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ");
  return `${lead}. Still detached by this attempt: ${parts}. Open this person's page and ${back.missingLinks > 0 ? (back.missingRoles > 0 ? "re-link the employee record and grant those roles again" : "re-link the employee record") : "grant those roles again"}; nothing else was changed.`;
}
