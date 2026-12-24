"use client";

import { useActionState } from "react";
import { linkEmployeeToUser, updateEmployee, updateOwnContactInfo } from "@/lib/actions/employees";
import type { ActionState } from "@/lib/actions/companies";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import { InfoHint } from "@/components/ui/info-hint";

const initialState: ActionState = { error: null };

interface EmployeeCore {
  id: string;
  job_title: string | null;
  employment_status: "active" | "on_leave" | "suspended" | "terminated";
  /** The recorded last day of a person who has left; shown, never edited here. */
  termination_date?: string | null;
  manager_id: string | null;
  recognised_prior_service_years: number | null;
  is_first_ever_employment: boolean | null;
}

export type PrivateFields = { personal_email: string | null; phone: string | null; date_of_birth: string | null };

export function EditEmployeeForm({
  employee,
  privateFields = null,
  privateFailed = false,
  showPrivate = false,
  linkedEmail,
  managers,
  canEditCore,
  isSelf,
  focusAccount = false,
  focusJob = false,
}: {
  employee: EmployeeCore;
  /** Private values, present only when the viewer is the employee or in-scope HR Admin; null otherwise (never sent). */
  privateFields?: PrivateFields | null;
  privateFailed?: boolean;
  showPrivate?: boolean;
  linkedEmail: string | null;
  managers: { id: string; first_name: string; last_name: string }[];
  canEditCore: boolean;
  isSelf: boolean;
  /** The person came from the Account setup step: the linked-login block is highlighted. */
  focusAccount?: boolean;
  /** The person came from a job/manager exception: the profile block is highlighted. */
  focusJob?: boolean;
}) {
  const [coreState, coreAction, corePending] = useActionState(updateEmployee, initialState);
  const [contactState, contactAction, contactPending] = useActionState(updateOwnContactInfo, initialState);
  const [linkState, linkAction, linkPending] = useActionState(linkEmployeeToUser, initialState);

  return (
    <div className="space-y-6">
      {showPrivate ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm" data-testid="private-fields">
          <dt className="text-muted-foreground">Personal email</dt>
          <dd>{privateFailed ? "Could not load" : privateFields?.personal_email ?? "—"}</dd>
          <dt className="text-muted-foreground">Phone</dt>
          <dd>{privateFailed ? "Could not load" : privateFields?.phone ?? "—"}</dd>
          <dt className="text-muted-foreground">Date of birth</dt>
          <dd>{privateFailed ? "Could not load" : privateFields?.date_of_birth ?? "—"}</dd>
        </dl>
      ) : null}

      {isSelf && !privateFailed ? (
        <form action={contactAction} className="space-y-3 border-t border-border pt-4">
          <input type="hidden" name="employeeId" value={employee.id} />
          <p className="text-sm font-medium">Update your contact info</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="personalEmail">Personal email</Label>
              <Input id="personalEmail" name="personalEmail" type="email" defaultValue={privateFields?.personal_email ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" name="phone" defaultValue={privateFields?.phone ?? ""} />
            </div>
          </div>
          {contactState.error ? <Alert variant="destructive">{contactState.error}</Alert> : null}
          <Button type="submit" size="sm" disabled={contactPending}>
            {contactPending ? "Saving…" : "Save contact info"}
          </Button>
        </form>
      ) : null}

      {canEditCore ? (
        <form action={coreAction} id="job" className={`space-y-3 border-t border-border pt-4 ${focusJob ? "rounded-md ring-2 ring-ring" : ""}`}>
          <input type="hidden" name="employeeId" value={employee.id} />
          <p className="text-sm font-medium">Edit profile (HR Admin)</p>
          <p className="text-sm text-muted-foreground">Job title, manager and status take effect when you save. Ending employment is a separate step on this page. A job title or pay change with an effective date is recorded on the Employment tab.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="jobTitle">Job title</Label>
              <Input id="jobTitle" name="jobTitle" defaultValue={employee.job_title ?? ""} />
            </div>
            {employee.employment_status === "terminated" ? (
              // A person who has left: the status and last day are shown, never posted. They change only through Correct exit date or Rehire (employment-exit-section.tsx).
              <div className="space-y-1.5" data-testid="status-readonly">
                <p className="text-sm font-medium">Status</p>
                <p className="text-sm">Employment ended{employee.termination_date ? ` (last day ${employee.termination_date})` : ""}</p>
                <p className="text-sm text-muted-foreground">Saving this form does not change the status or the last day.</p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="employmentStatus">
                  Status
                  <InfoHint label="Status" className="ml-1">
                    <p>To end someone&apos;s employment use End employment on this page. It asks for the last day, when access ends and a reason, and shows what will be affected first.</p>
                  </InfoHint>
                </Label>
                <Select id="employmentStatus" name="employmentStatus" defaultValue={employee.employment_status}>
                  <option value="active">Active</option>
                  <option value="on_leave">On leave</option>
                  <option value="suspended">Suspended</option>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="managerId">Manager</Label>
              <Select id="managerId" name="managerId" defaultValue={employee.manager_id ?? ""}>
                <option value="">None</option>
                {managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.first_name} {m.last_name}
                  </option>
                ))}
              </Select>
            </div>
            {showPrivate && privateFields ? (
              <div className="space-y-1.5">
                <input type="hidden" name="dobIncluded" value="1" />
                {/* the stored value this form was built from: lets the database refuse an outdated explicit edit or removal */}
                <input type="hidden" name="dobExpected" value={privateFields.date_of_birth ?? ""} />
                <Label htmlFor="dateOfBirth">Date of birth</Label>
                <Input id="dateOfBirth" name="dateOfBirth" type="date" defaultValue={privateFields.date_of_birth ?? ""} />
                {privateFields.date_of_birth ? (
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <input type="checkbox" name="dobClear" value="1" className="h-4 w-4" /> Remove the stored date of birth
                  </label>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="recognisedPriorServiceYears">
                Recognised prior service (years)
                <InfoHint label="Recognised prior service" className="ml-1">
                  <p>Poland only, optional HR reference data. Enginious grants every Poland employee a flat 26 working days of Annual Leave per calendar year as a company benefit; this field does not affect that calculation.</p>
                </InfoHint>
              </Label>
              <Input
                id="recognisedPriorServiceYears"
                name="recognisedPriorServiceYears"
                type="number"
                step="0.5"
                min="0"
                defaultValue={employee.recognised_prior_service_years ?? ""}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="isFirstEverEmployment">
                First-ever job?
                <InfoHint label="First-ever job" className="ml-1">
                  <p>Poland only, optional HR reference data. It does not gate or change Annual Leave accrual, which is a flat 26-day/year company benefit for every Poland employee regardless of this field.</p>
                </InfoHint>
              </Label>
              <Select
                id="isFirstEverEmployment"
                name="isFirstEverEmployment"
                defaultValue={employee.is_first_ever_employment === null ? "" : String(employee.is_first_ever_employment)}
              >
                <option value="">Not yet confirmed</option>
                <option value="true">Yes — this is their first job ever</option>
                <option value="false">No — they have worked before</option>
              </Select>
            </div>
          </div>
          {coreState.error ? <Alert variant="destructive">{coreState.error}</Alert> : null}
          {!coreState.error && coreState.warning ? <Alert>{coreState.warning}</Alert> : null}
          <Button type="submit" size="sm" disabled={corePending}>
            {corePending ? "Saving…" : "Save profile"}
          </Button>
        </form>
      ) : null}

      {canEditCore ? (
        <form action={linkAction} id="account" className={`space-y-3 border-t border-border pt-4 ${focusAccount ? "rounded-md ring-2 ring-ring" : ""}`}>
          <input type="hidden" name="employeeId" value={employee.id} />
          <p className="text-sm font-medium">Linked login (account invitation)</p>
          <p className="text-sm text-muted-foreground">
            {linkedEmail
              ? "This record is linked to a login, so its owner sees their own profile, leave, and approvals."
              : "Not linked to a login yet — this person can't sign in as themselves until you link one."}
          </p>
          <div className="max-w-sm space-y-1.5">
            <Label htmlFor="email">Account email</Label>
            <Input id="email" name="email" type="email" placeholder="name@enginious.ae" defaultValue={linkedEmail ?? ""} />
            <p className="text-sm text-muted-foreground">
              Must already be invited from People & Access. Clear this field and save to unlink.
            </p>
          </div>
          {linkState.error ? <Alert variant="destructive">{linkState.error}</Alert> : null}
          <Button type="submit" size="sm" variant="outline" disabled={linkPending}>
            {linkPending ? "Saving…" : linkedEmail ? "Update link" : "Link account"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
