"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { ROLES, ROLE_LABELS } from "@enginious-hr/domain";
import { assignRole } from "@/lib/actions/users";
import { ALL_COMPANIES_CHOICE } from "@/lib/people-access/role-scope";
import type { ActionState } from "@/lib/actions/companies";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";

const initialState: ActionState = { error: null };

export function AssignRoleForm({
  users,
  companies,
  defaultUserId,
}: {
  users: { id: string; email: string; full_name: string | null }[];
  companies: { id: string; legal_name: string }[];
  /** Opened from one person's page: that person is already chosen. */
  defaultUserId?: string;
}) {
  const [state, formAction, pending] = useActionState(assignRole, initialState);
  // Sent from onSubmit rather than the form's action: React resets a form after its action, and a select then shows its first option
  // although the choice is still held. Sending it this way leaves every field exactly as it was chosen when a save is refused.
  const send = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => formAction(data)); };
  // Controlled, so a refused grant keeps what was chosen.
  const [userId, setUserId] = useState(defaultUserId ?? "");
  const [role, setRole] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const allCompanies = companyId === ALL_COMPANIES_CHOICE;

  return (
    <form onSubmit={send} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="userId">User</Label>
        <Select id="userId" name="userId" value={userId} onChange={(e) => setUserId(e.target.value)} required>
          <option value="" disabled>
            Select…
          </option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.full_name ?? u.email}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="role">Role</Label>
        <Select id="role" name="role" value={role} onChange={(e) => setRole(e.target.value)} required>
          <option value="" disabled>
            Select…
          </option>
          {ROLES.filter((r) => r !== "ceo" && r !== "cto").map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="companyId">Company</Label>
        <Select id="companyId" name="companyId" value={companyId} onChange={(e) => { setCompanyId(e.target.value); setConfirmAll(false); }} required>
          <option value="" disabled>
            Select a company…
          </option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.legal_name}
            </option>
          ))}
          <option value={ALL_COMPANIES_CHOICE}>All companies (every company, now and later)</option>
        </Select>
        <p className="text-xs text-muted-foreground">A role is for one named company. Choose All companies only for a role that is meant to be global.</p>
      </div>
      {allCompanies ? (
        <Alert data-testid="all-companies-confirm">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirmAllCompanies" value="yes" checked={confirmAll} onChange={(e) => setConfirmAll(e.target.checked)} className="mt-0.5" />
            <span>
              I confirm this {role ? ROLE_LABELS[role as keyof typeof ROLE_LABELS] : "role"} grant applies to <strong>every company</strong>, including companies added later. It gives access to every company&apos;s records that the role can see.
            </span>
          </label>
        </Alert>
      ) : null}
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
      <Button type="submit" disabled={pending || (allCompanies && !confirmAll)}>
        {pending ? "Granting…" : allCompanies ? "Grant role for all companies" : "Grant role"}
      </Button>
    </form>
  );
}
