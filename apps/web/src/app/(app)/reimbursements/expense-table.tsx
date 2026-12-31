import { dateText } from "@/lib/projects/format";
import Link from "next/link";
import { money, STAGE_LABEL, waitedDays, type ExpenseRow } from "@/lib/expenses/data";

/** One card per expense: what it is, where it stands, who has it and what happens next. Reads well at phone width without a table. */
export function ExpenseCards({ rows, showClaimant = false }: { rows: ExpenseRow[]; showClaimant?: boolean }) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => {
        const open = !["cleared", "rejected", "withdrawn"].includes(r.stage);
        return (
          <li key={r.claim_id} className="py-2" data-testid={`expense-${r.claim_id}`}>
            <Link href={`/reimbursements/${r.claim_id}`} className="flex min-h-[40px] flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-sm hover:bg-secondary/40">
              <span className="min-w-0 break-words font-medium">{showClaimant || r.mine === false ? `${r.claimant}: ` : ""}{r.purpose || r.category}</span>
              <span className="whitespace-nowrap tabular-nums">{r.share ? "Your part " : ""}{money(r.currency, r.amount)}</span>
              <span className="w-full break-words text-sm text-muted-foreground">
                {dateText(r.expense_date)} · {r.job} · <strong className="font-medium text-foreground">{STAGE_LABEL[r.stage]}</strong>
                {r.step.people.length > 0 && open ? ` · with ${r.step.people.join(r.step.all ? " and " : " or ")}` : ""}
                {open && r.stage !== "draft" ? ` · ${waitedDays(r.step.since)} d at this step` : ""}
                {r.late_days ? ` · sent ${r.late_days} days after the date` : ""}
              </span>
              {r.step.blocker && open ? <span className="w-full text-sm text-destructive">{r.step.blocker}</span> : null}
              {r.action ? <span className="text-sm font-medium text-accent">{r.action} →</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
