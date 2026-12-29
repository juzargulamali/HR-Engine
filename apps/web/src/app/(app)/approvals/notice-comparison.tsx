import { noticeComparison } from "@/lib/roundA/comparison";
import type { CorrectionNotice } from "@/lib/roundA/data";

/** Shown beside the answer controls of the same notice. One column on a phone, two from small screens up. */
export function NoticeComparison({ notice }: { notice: CorrectionNotice }) {
  const c = noticeComparison(notice);
  if (!c) return <p role="alert" className="text-destructive">The before and after values could not be shown. Do not answer until you have seen them; reload, or ask HR.</p>;
  return (
    <div className="space-y-1" data-testid="notice-comparison">
      {c.day ? <p><span className="text-muted-foreground">Work date: </span>{c.day}{notice.time_zone ? <span className="text-muted-foreground"> · times in {notice.time_zone}</span> : null}</p> : null}
      <dl className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-md border p-2"><dt className="text-muted-foreground">{c.rows.beforeLabel}</dt><dd>{c.rows.before}</dd></div>
        <div className="rounded-md border p-2"><dt className="text-muted-foreground">{c.rows.afterLabel}</dt><dd className="font-medium">{c.rows.after}</dd></div>
      </dl>
      {c.effects.map((e) => <p key={e}>{e}</p>)}
      <p className={notice.effective ? "text-muted-foreground" : "text-warning"}>{c.state}</p>
    </div>
  );
}
