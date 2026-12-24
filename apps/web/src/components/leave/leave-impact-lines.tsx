import { confirmationLine, dayCount, impactWarning, type LeaveRequestImpact } from "@/lib/leave/requestPreview";

/**
 * The balance effect of one leave request, for the person deciding it and for HR (HR Batch 1: Q28, LEAVE-07, LEAVE-12). The same figures the requester saw before
 * sending: available, waiting, left if approved, confirmed or provisional, and any advance leave. `null` means the figures could not be read: said in words, never zero.
 */
export function LeaveImpactLines({ impact }: { impact: LeaveRequestImpact | null }) {
  if (impact === null) {
    return <p className="mt-1 text-xs text-muted-foreground" data-testid="leave-impact-failed">The balance for this request could not be loaded. This is not a zero balance.</p>;
  }
  const p = impact.position;
  if (p.kind === "none") return <p className="mt-1 text-xs text-muted-foreground" data-testid="leave-impact-none">This kind of leave has no balance of its own and is not taken from Annual Leave.</p>;
  const warning = impactWarning(impact);
  const confirmation = confirmationLine(p);
  const known = (n: number | null) => (n === null ? "not known" : dayCount(n));
  return (
    <div className="mt-1 space-y-0.5 text-xs text-muted-foreground" data-testid="leave-impact">
      <p>
        Available {known(p.available)} · other requests waiting {known(p.pending)} · {impact.waiting ? "left if approved" : "left now"}{" "}
        <span className={p.projected !== null && p.projected < 0 ? "font-medium text-warning" : "font-medium text-foreground"}>{p.projected === null ? "not known" : p.projected < 0 ? `${dayCount(-p.projected)} short` : dayCount(p.projected)}</span>
      </p>
      {confirmation ? <p className={p.confirmed ? undefined : "text-warning"}>{p.confirmed ? confirmation : confirmation.replace(" You can ask HR to review your balance.", "")}</p> : null}
      {warning ? <p className="font-medium text-warning" data-testid="leave-impact-warning">{warning}</p> : null}
    </div>
  );
}
