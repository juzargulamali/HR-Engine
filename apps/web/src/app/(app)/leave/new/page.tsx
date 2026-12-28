import { LoadError } from "@/components/workspace/states";
import { resolvePolicyVersionAsOf, getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { LeaveRequestForm } from "./leave-request-form";
import { parseRecoveryUsable, type RecoveryUsable } from "@/lib/leave/recoveryUsable";

export const metadata = { title: "Request leave" };

export default async function NewLeaveRequestPage() {
  const session = await getCurrentSession();
  if (!session) return null;

  // A failed role / employee read is not "no employee record": say it could not load.
  if (session.loadFailed) return <LoadError what="your account" />;

  if (!session.employeeId) {
    return (
      <Alert variant="destructive">No employee record is linked to your account — you can&apos;t submit a leave request.</Alert>
    );
  }

  const supabase = await createClient();
  const { data: employee, error: employeeError } = await supabase
    .from("employees")
    .select("country_code")
    .eq("id", session.employeeId)
    .single();
  // A failed read must never read as "HR hasn't activated a leave policy": that message is only for a read that succeeded with no active policy.
  const loadFailed = (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Request leave</CardTitle>
      </CardHeader>
      <CardContent>
        <LoadError what="your leave policy" retryHref="/leave/new" note="This is a problem loading the information, not a missing policy. You can try again in a moment." />
      </CardContent>
    </Card>
  );
  if (employeeError) return loadFailed;

  // This employee's own business-local date — which leave policy is "in
  // effect today" must resolve against their own country's calendar day,
  // not the server's UTC one.
  const today = getBusinessDateString(resolveCountryTimeZone(employee?.country_code));

  // The leave type list is resolved against the policy version in effect on
  // the leave's start_date — not today — the same rule submitLeaveRequest()
  // and guard_leave_request_type() apply, so a request that starts after a
  // newer policy takes effect sees that policy's leave types, not today's.
  // Every version (not just whichever is active today) is sent down so the
  // form can re-resolve as the employee changes the start date, entirely
  // client-side. Uncontrolled free-text leave types used to be allowed as a
  // fallback when none was configured; now submission is blocked outright
  // with a clear HR-configuration message instead, both here and
  // (authoritatively) in submitLeaveRequest() itself.
  let versions: { id: string; effectiveFrom: string; effectiveTo: string | null; versionNo: number; status: "draft" | "active" | "superseded" }[] = [];
  let leaveTypesByVersion: Record<string, { code: string; name: string }[]> = {};
  if (employee) {
    const { data: versionRows, error: versionsError } = await supabase
      .from("policy_versions")
      .select("id, status, effective_from, effective_to, version_no")
      .eq("country_code", employee.country_code)
      .eq("policy_type", "leave_rules");
    if (versionsError) return loadFailed;
    versions = (versionRows ?? []).map((v) => ({
      id: v.id,
      effectiveFrom: v.effective_from,
      effectiveTo: v.effective_to,
      versionNo: v.version_no,
      status: v.status,
    }));

    const versionIds = versions.map((v) => v.id);
    if (versionIds.length > 0) {
      const { data: leaveTypeRows, error: leaveTypesError } = await supabase
        .from("policy_leave_types")
        .select("policy_version_id, leave_type_code, name")
        .in("policy_version_id", versionIds);
      if (leaveTypesError) return loadFailed;
      leaveTypesByVersion = {};
      for (const row of leaveTypeRows ?? []) {
        (leaveTypesByVersion[row.policy_version_id] ??= []).push({ code: row.leave_type_code, name: row.name });
      }
    }
  }

  const hasAnyActivePolicy = resolvePolicyVersionAsOf(versions, today) !== null;

  // HR Batch 1 round 2: how much Recovery Leave a new request can use now, and how much is waiting for HR (on hold, or with no date). undefined = not
  // installed in this environment (nothing is said); null = the read failed (said on the form, never read as "nothing is waiting").
  const usableRes = await supabase.rpc("recovery_credit_summary", { p_employee_id: session.employeeId });
  const recoveryUsable: RecoveryUsable | null | undefined = usableRes.error && (usableRes.error.code === "42883" || usableRes.error.code === "PGRST202") ? undefined
    : usableRes.error ? null : parseRecoveryUsable(usableRes.data);
  if (recoveryUsable === null) console.error("[leave] the usable Recovery Leave could not be loaded", usableRes.error);

  // Q15: who to speak to, in private, about a kind of leave this form does not list: the active HR Admins of the person's own company, by name
  // (leave_my_hr_contacts). undefined = not installed here (the general sentence is shown); null = the read failed (said on the form, never "nobody").
  const contactsRes = await supabase.rpc("leave_my_hr_contacts");
  const hrContacts: string[] | null | undefined = contactsRes.error && (contactsRes.error.code === "42883" || contactsRes.error.code === "PGRST202") ? undefined
    : !contactsRes.error && Array.isArray(contactsRes.data) && contactsRes.data.every((n) => typeof n === "string" && n.trim() !== "") ? (contactsRes.data as string[]) : null;
  if (hrContacts === null) console.error("[leave] the HR contacts could not be loaded", contactsRes.error);

  // P2: an earlier employment period still to be reviewed holds Annual Leave. Same three answers as above: not installed, could not be read, yes or no.
  const holdRes = await supabase.rpc("my_annual_leave_hold");
  const annualHold: boolean | null | undefined = holdRes.error && (holdRes.error.code === "42883" || holdRes.error.code === "PGRST202") ? undefined
    : !holdRes.error && typeof holdRes.data === "boolean" ? holdRes.data : null;
  if (annualHold === null) console.error("[leave] the Annual Leave hold could not be read", holdRes.error);

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Request leave</CardTitle>
      </CardHeader>
      <CardContent>
        {!hasAnyActivePolicy ? (
          <Alert variant="destructive">
            HR hasn&apos;t activated a leave policy for your country yet. Leave requests can&apos;t be submitted until
            one is active — ask HR Admin to activate one.
          </Alert>
        ) : (
          <LeaveRequestForm
            versions={versions}
            leaveTypesByVersion={leaveTypesByVersion}
            today={today}
            recoveryUsable={recoveryUsable}
            hrContacts={hrContacts}
            annualHold={annualHold}
            // Q11: Poland counts leave by scheduled hours. The app has no validated hours method, so a half-day request is kept for HR and is never approved or charged (20270126000600); it is said, not hidden.
            partDayNote={employee?.country_code === "PL" ? "In Poland leave is counted by scheduled hours. The app does not calculate hours yet, so a half-day request cannot be approved here: it is kept for HR and nothing is taken from your balance. Send whole days, or speak to HR about a part-day." : undefined}
          />
        )}
      </CardContent>
    </Card>
  );
}
