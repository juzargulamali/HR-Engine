import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import type { RecoveryCreditLot } from "@/lib/actions/recoveryCredit";
import { creditReminder } from "@/lib/leave/creditReminder";
import { waitingParts } from "@/lib/leave/recoveryUsable";
import { InfoHint } from "@/components/ui/info-hint";

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const days = (n: number) => `${Number(n)} day${Number(n) === 1 ? "" : "s"}`;

/**
 * The person's own Recovery Leave credits (HR Batch 1): each credit still holding days, with the LAST date it can be used. Credits that have no date yet are listed
 * apart, never given a made-up date. A credit on hold says so. `null` = the read failed (said, never shown as no credits). Read only.
 */
export function MyRecoveryCredits({ lots, today }: { lots: RecoveryCreditLot[] | null; today?: string }) {
  if (lots === null) return <LoadError what="your Recovery Leave credits" retryHref="/leave" note="This is a problem loading the information, not an empty list." />;
  if (lots.length === 0) return null;
  const dated = lots.filter((l) => l.final_usable_date !== null);
  const undated = lots.filter((l) => l.final_usable_date === null);
  const stateNote = (l: RecoveryCreditLot) =>
    l.state === "on_hold" ? "On hold while HR reviews it. These days are kept apart from your balance: they cannot be used for leave and will not expire until HR has finished the review."
      : l.state === "lapsed" ? "Its last usable date has passed."
        : null;
  const sum = (state: RecoveryCreditLot["state"]) => lots.filter((l) => l.state === state).reduce((n, l) => n + Number(l.days_remaining), 0);
  const waiting = waitingParts({ onHold: sum("on_hold"), undated: sum("no_date") });
  return (
    <Card data-testid="my-recovery-credits">
      <CardHeader><CardTitle>Your Recovery Leave credits</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        {waiting !== "" ? <p className="text-warning" data-testid="my-recovery-credits-waiting">Waiting for HR to review: {waiting}. A leave request cannot use these days until HR has reviewed them. They are not lost and do not expire while they wait. Ask HR if you need them reviewed soon.</p> : null}
        {dated.length > 0 ? (
          <ul className="space-y-1.5" data-testid="my-recovery-credits-dated">
            {dated.map((l) => (
              <li key={l.credit_id}>
                <span className="font-medium tabular-nums">{days(l.days_remaining)}</span> earned {longDate(l.earned_date)} · last usable date <span className="font-medium">{longDate(l.final_usable_date!)}</span>
                {l.extended_from ? <span className="text-muted-foreground"> (extended by HR)</span> : null}
                {stateNote(l) ? <span className="block text-warning">{stateNote(l)}</span> : null}
                {(() => {
                  // Q17: an on-screen reminder 30, 15 and 7 days before the last usable date. Shown when this page is opened; nothing is sent.
                  const r = today ? creditReminder(l, today) : null;
                  return r ? <span className={r.stage === 7 ? "block font-medium text-warning" : "block text-warning"} data-testid="recovery-credit-reminder" data-stage={r.stage}>{r.text}</span> : null;
                })()}
              </li>
            ))}
          </ul>
        ) : null}
        {undated.length > 0 ? (
          <div className="space-y-1.5" data-testid="my-recovery-credits-undated">
            <p className="font-medium">Credits with no last usable date recorded</p>
            <ul className="space-y-1.5">
              {undated.map((l) => (
                <li key={l.credit_id}>
                  <span className="font-medium tabular-nums">{days(l.days_remaining)}</span> earned {longDate(l.earned_date)}
                  {l.state === "on_hold" ? <span className="block text-warning">On hold while HR reviews it. These days are kept apart from your balance: they cannot be used for leave and will not expire until HR has finished the review.</span> : null}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">No date is set for these yet, so they cannot be used for leave until HR records one. Ask HR to review them.<InfoHint label="days with no date" className="ml-1">They do not expire while they wait.</InfoHint></p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
