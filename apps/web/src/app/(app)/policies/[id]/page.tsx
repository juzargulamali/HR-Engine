import Link from "next/link";
import { momentDateText } from "@/lib/format/business-date";
import { notFound } from "next/navigation";
import {
  canActivatePolicy,
  canEditDraftPolicyContent,
  canViewDraftPolicies,
  getBusinessDateString,
  parseRecoveryWindowRules,
  resolveCountryTimeZone,
} from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActivateButton } from "../activate-button";
import { ActivateRecoveryWindowsForm } from "./activate-recovery-windows-form";
import { DeactivateRecoveryWindowsForm } from "./deactivate-recovery-windows-form";
import { AddLeaveTypeForm } from "./add-leave-type-form";
import { EmptyState } from "@/components/ui/empty-state";
import { BackLink } from "@/components/workspace/list-memory";
import { policyTitle, readablePayload } from "@/lib/policies/readable";

export const metadata = { title: "Policy" };

export default async function PolicyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  const { data: policy } = await supabase
    .from("policy_versions")
    .select("id, country_code, policy_type, version_no, status, effective_from, effective_to, payload, created_by, approved_by, approved_at, activation_record")
    .eq("id", id)
    .maybeSingle();

  if (!policy) notFound();

  const { data: country } = await supabase.from("countries").select("name").eq("code", policy.country_code).single();
  const { data: leaveTypes } =
    policy.policy_type === "leave_rules"
      ? await supabase
          .from("policy_leave_types")
          .select("id, leave_type_code, name, accrual_method, accrual_rate_per_period, max_balance_days, carryover_max_days")
          .eq("policy_version_id", policy.id)
      : { data: null };

  const isDrafter = policy.created_by === session.userId;
  const canActivate = policy.status === "draft" && canActivatePolicy(session.grants, policy.country_code, isDrafter);

  // A window-based Recovery Leave policy (working periods + 24-elapsed-hour
  // windows) has its own machine-readable rules, database-generated wording and
  // a controlled activation (effective date chosen by HR, never retroactive).
  const isWindowsPolicy = policy.policy_type === "overtime_rules" && policy.payload?.model === "recovery_windows";
  const parsedRules = isWindowsPolicy ? parseRecoveryWindowRules(policy.payload.rules) : null;
  const windowsRules = parsedRules && "rules" in parsedRules ? parsedRules.rules : null;
  const wording = typeof policy.payload?.wording === "string" ? (policy.payload.wording as string) : null;
  const countryTz = resolveCountryTimeZone(policy.country_code);
  const minEffective = (() => {
    const today = getBusinessDateString(countryTz);
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const { data: currentlyInForce } = isWindowsPolicy
    ? await supabase
        .from("policy_versions")
        .select("version_no")
        .eq("country_code", policy.country_code)
        .eq("policy_type", "overtime_rules")
        .eq("status", "active")
        .neq("id", policy.id)
        .is("effective_to", null)
        .maybeSingle()
    : { data: null };
  const canEditContent = policy.status === "draft" && canEditDraftPolicyContent(session.grants, policy.country_code);
  // Only an HR Admin may read the processor status; the CEO/CTO activation is still checked by the database.
  const hrCanReadScheduler = isWindowsPolicy && canEditDraftPolicyContent(session.grants, policy.country_code);
  const { data: schedulerStatus } = hrCanReadScheduler && policy.status === "draft" ? await supabase.rpc("recovery_scheduler_status") : { data: null };
  // HR and the executives read the stored values as they are; everyone else reads them in plain words (the database already limits them to policies in force).
  const isConsoleUser = canViewDraftPolicies(session.grants, policy.country_code);
  const facts = readablePayload(policy.payload);
  const canDisable = isWindowsPolicy && policy.status === "active" && canViewDraftPolicies(session.grants, policy.country_code);

  return (
    <div className="space-y-6">
      <BackLink section="policies" fallback="/policies">Back to policies</BackLink>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{isConsoleUser ? <span className="capitalize">{policy.policy_type.replace(/_/g, " ")}</span> : policyTitle(policy.policy_type)}</h1>
          <p className="text-muted-foreground">
            {country?.name}{isConsoleUser ? ` · version ${policy.version_no}` : ""} · {isConsoleUser ? "effective" : "in force since"} {policy.effective_from}
            {policy.effective_to ? ` – ${policy.effective_to}` : isConsoleUser ? " – open-ended" : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isConsoleUser ? (
            <Badge variant={policy.status === "active" ? "default" : policy.status === "draft" ? "secondary" : "outline"}>
              {policy.status}
            </Badge>
          ) : null}
          {canActivate && !isWindowsPolicy ? <ActivateButton policyVersionId={policy.id} /> : null}
        </div>
      </div>

      {policy.status === "draft" && isDrafter ? (
        <p className="text-sm text-muted-foreground">
          You drafted this version — a different HR Admin or the CEO/CTO for {country?.name} needs to activate it.
        </p>
      ) : null}

      {isWindowsPolicy ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>How Recovery Leave is calculated</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {windowsRules ? (
                <Table stack>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rule</TableHead>
                      <TableHead>Value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow><TableCell>Window length (real elapsed hours)</TableCell><TableCell>{windowsRules.windowHours} h</TableCell></TableRow>
                    <TableRow><TableCell>Clocked-out gap that ends a working period</TableCell><TableCell>{windowsRules.restGapHours} h or more</TableCell></TableRow>
                    <TableRow><TableCell>Normal working day</TableCell><TableCell>up to and including {windowsRules.normalDay.zeroMaxHours} h = 0 · over {windowsRules.normalDay.zeroMaxHours} h up to and including {windowsRules.normalDay.halfMaxHours} h = 0.5 day · over {windowsRules.normalDay.halfMaxHours} h = 1 day</TableCell></TableRow>
                    <TableRow><TableCell>Weekly rest day / public holiday</TableCell><TableCell>under {windowsRules.restDay.zeroBelowHours} h = 0 · {windowsRules.restDay.zeroBelowHours} h up to and including {windowsRules.restDay.halfMaxHours} h = 0.5 day · over {windowsRules.restDay.halfMaxHours} h = 1 day</TableCell></TableRow>
                    <TableRow><TableCell>Maximum per window</TableCell><TableCell>{windowsRules.maxDaysPerWindow} day</TableCell></TableRow>
                    <TableRow><TableCell>Normal daily requirement (display only)</TableCell><TableCell>{windowsRules.normalDayRequiredHours} recorded hours</TableCell></TableRow>
                    <TableRow><TableCell>HR long-work alert</TableCell><TableCell>{windowsRules.alertWorkHours} recorded hours without a {windowsRules.restGapHours} h rest</TableCell></TableRow>
                    <TableRow><TableCell>Expiry</TableCell><TableCell>{windowsRules.expiryDays} days after earning · never converted to cash</TableCell></TableRow>
                  </TableBody>
                </Table>
              ) : (
                <p className="text-destructive">These rules are not valid: {parsedRules && "issues" in parsedRules ? parsedRules.issues.join(" ") : "missing"}</p>
              )}
              {wording ? (
                <div>
                  <p className="mb-1 font-medium">Policy wording (generated from the rules above — it cannot disagree with the calculation)</p>
                  <div className="space-y-2 rounded-md bg-secondary/60 p-4 text-sm">
                    {wording.split("\n").map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                </div>
              ) : null}
              {typeof policy.payload?.statutory_safeguard === "string" ? (
                <p className="text-sm text-muted-foreground">{policy.payload.statutory_safeguard as string}</p>
              ) : null}
            </CardContent>
          </Card>

          {policy.activation_record ? (
            <Card>
              <CardHeader>
                <CardTitle>Activation record</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                Activated {momentDateText(String(policy.activation_record.activated_at ?? ""), countryTz)} with a controlled effective date of{" "}
                {String(policy.activation_record.effective_from ?? "")}
                {policy.activation_record.supersedes_version_no
                  ? `; version ${policy.activation_record.supersedes_version_no} ended on ${policy.activation_record.supersedes_ended_on}.`
                  : "."}
              </CardContent>
            </Card>
          ) : null}

          {canActivate ? (
            <Card>
              <CardHeader>
                <CardTitle>Activate with a controlled effective date</CardTitle>
              </CardHeader>
              <CardContent>
                <ActivateRecoveryWindowsForm
                  policyVersionId={policy.id}
                  minDate={minEffective}
                  plannedDate={policy.effective_from}
                  canChooseDate={canEditDraftPolicyContent(session.grants, policy.country_code)}
                  countryName={country?.name ?? policy.country_code}
                  supersedesLabel={currentlyInForce ? `Version ${currentlyInForce.version_no}` : null}
                  scheduler={schedulerStatus ? { ready: schedulerStatus.scheduler_ready.ready, reasons: schedulerStatus.scheduler_ready.reasons } : null}
                />
              </CardContent>
            </Card>
          ) : null}

          {canDisable ? (
            <Card>
              <CardHeader>
                <CardTitle>Stop using these rules for new working periods</CardTitle>
              </CardHeader>
              <CardContent>
                <DeactivateRecoveryWindowsForm policyVersionId={policy.id} minDate={minEffective} countryName={country?.name ?? policy.country_code} />
              </CardContent>
            </Card>
          ) : null}
        </>
      ) : null}

      {isConsoleUser ? (
        <Card>
          <CardHeader>
            <CardTitle>Payload</CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-md bg-secondary/60 p-4 text-sm">{JSON.stringify(policy.payload, null, 2)}</pre>
          </CardContent>
        </Card>
      ) : facts.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>What it says</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {facts.map((f) => (
                <div key={f.label}>
                  <dt className="text-sm text-muted-foreground">{f.label}</dt>
                  <dd className="break-words text-sm font-medium">{f.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}

      {policy.policy_type === "leave_rules" ? (
        <Card>
          <CardHeader>
            <CardTitle>Leave types</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Accrual</TableHead>
                  <TableHead>Rate/period</TableHead>
                  <TableHead>Max balance</TableHead>
                  <TableHead>Carryover</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(leaveTypes ?? []).map((lt) => (
                  <TableRow key={lt.id}>
                    <TableCell className="font-mono text-sm">{lt.leave_type_code}</TableCell>
                    <TableCell>{lt.name}</TableCell>
                    <TableCell>{lt.accrual_method.replace(/_/g, " ")}</TableCell>
                    <TableCell>{lt.accrual_rate_per_period ?? "—"}</TableCell>
                    <TableCell>{lt.max_balance_days ?? "—"}</TableCell>
                    <TableCell>{lt.carryover_max_days ?? "—"}</TableCell>
                  </TableRow>
                ))}
                {(leaveTypes ?? []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6}>
                      <EmptyState dense title="No leave types added yet." />
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
            {/* HR Batch 1 (Q02, F8, LEAVE-04/06): what these two columns do today, so nobody reads them as rules the system applies on its own. */}
            <p className="text-sm text-muted-foreground" data-testid="carry-limit-note">
              Carryover and max balance are recorded here for reference. They are not applied automatically: carry-over limits are applied by HR when an
              employee&apos;s balance is confirmed, and the max balance never withholds Annual Leave that is newly due (for example 7 days carried in plus 26
              newly due make 33). Automatic accrual is switched off.
            </p>

            {canEditContent ? <AddLeaveTypeForm policyVersionId={policy.id} /> : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
