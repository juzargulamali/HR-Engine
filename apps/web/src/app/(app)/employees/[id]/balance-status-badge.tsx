import { Badge } from "@/components/ui/badge";
import { BALANCE_STATUS_LABEL, type BalanceStatus } from "@/lib/hr/leaveBalances";

const VARIANT: Record<BalanceStatus, "success" | "warning" | "secondary"> = { confirmed: "success", needs_review: "warning", pending: "secondary" };
const MARK: Record<BalanceStatus, string> = { confirmed: "✓", needs_review: "!", pending: "…" };

/** The Pending / Confirmed / Needs review word. The word carries the meaning (plus a mark), never the colour alone. */
export function BalanceStatusBadge({ status, label, testId }: { status: BalanceStatus; label?: string; testId?: string }) {
  return (
    <Badge variant={VARIANT[status]} data-testid={testId} data-status={status}>
      <span aria-hidden="true">{MARK[status]} </span>
      {label ? `${label}: ` : ""}{BALANCE_STATUS_LABEL[status]}
    </Badge>
  );
}
