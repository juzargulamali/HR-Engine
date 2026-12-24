"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { extendRecoveryCredit, holdRecoveryCredit, releaseRecoveryCreditHoldForCredit, type RecoveryCreditLot } from "@/lib/actions/recoveryCredit";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert } from "@/components/ui/alert";
import { LoadError } from "@/components/workspace/states";
import { waitingParts } from "@/lib/leave/recoveryUsable";

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const days = (n: number) => `${Number(n)} day${Number(n) === 1 ? "" : "s"}`;

type Mode = null | "hold" | "release" | "extend";

/**
 * One credit and, for an HR Admin of the company, its three small controls. What was typed stays after a refusal: the fields are held in state and only cleared
 * when the save succeeded. The database decides who may do each (never HR's own credit) and records who did it.
 */
function CreditRow({ lot, canManage }: { lot: RecoveryCreditLot; canManage: boolean }) {
  const router = useRouter();
  const uid = useId();
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState("");
  const [newDate, setNewDate] = useState("");
  // One reference per opened extension form, so pressing Save twice records one extension.
  const [requestKey, setRequestKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const open = (m: Mode) => {
    setMode(m); setError(null); setSaved(null); setText(""); setNewDate("");
    if (m === "extend") setRequestKey(`extend:${lot.credit_id}:${crypto.randomUUID()}`);
  };
  const save = () => {
    setError(null);
    start(async () => {
      let res: { error: string | null };
      try {
        res = mode === "hold" ? await holdRecoveryCredit({ creditId: lot.credit_id, reason: text })
          : mode === "release" ? await releaseRecoveryCreditHoldForCredit({ creditId: lot.credit_id, resolution: text })
            : await extendRecoveryCredit({ creditId: lot.credit_id, newExpiryDate: newDate, reason: text, requestKey });
      } catch {
        res = { error: "The connection was lost, so it is not known whether this was saved. Reload the page and check before trying again." };
      }
      if (res.error) { setError(res.error); return; }
      setSaved(mode === "hold" ? "The credit is on hold. Its days cannot be used or expire until the hold is released."
        : mode === "release" ? "The hold was released. The days are back in the balance with their original dates."
          : wasOnHold ? "The extension was recorded and the hold has ended. The days are back in the balance with the new date." : "The extension was recorded.");
      setMode(null);
      router.refresh();
    });
  };

  // The date is compared with the viewer's own calendar day only to word a warning; the database decides what is usable.
  const wasOnHold = lot.state === "on_hold";
  const datePassed = lot.final_usable_date !== null && lot.final_usable_date < new Date().toISOString().slice(0, 10);
  const label = mode === "hold" ? "Why this credit is being put on hold" : mode === "release" ? "How the review ended" : "Reason for the extension (name the document or decision it rests on)";
  return (
    <li className="space-y-2 py-2" data-testid={`recovery-credit-${lot.credit_id}`}>
      <p>
        <span className="font-medium tabular-nums">{days(lot.days_remaining)}</span> earned {longDate(lot.earned_date)} ·{" "}
        {lot.final_usable_date ? <>last usable date <span className="font-medium">{longDate(lot.final_usable_date)}</span></> : <span className="text-warning">no last usable date recorded</span>}
        {lot.extended_from ? <span className="text-muted-foreground"> (extended; it was due to end on {longDate(lot.extended_from)})</span> : null}
      </p>
      {lot.state === "on_hold" ? (
        <p className="text-warning" data-testid={`recovery-credit-hold-${lot.credit_id}`}>
          On hold for review{lot.hold_reason ? `: ${lot.hold_reason}` : "."} Its days are kept apart from the balance: a leave request cannot use them and they cannot expire until an HR Admin releases the hold and says how the review ended.
          {datePassed ? " Its last usable date has passed: releasing the hold returns the days with that date, so they still cannot be used. To make them usable, use Extend and give the new date and the reason." : ""}
        </p>
      ) : null}
      {lot.state === "no_date" ? <p className="text-warning">No date is recorded, so a leave request cannot use these days and they do not expire. They wait for HR to record the verified dates.</p> : null}
      {lot.state === "lapsed" ? <p className="text-muted-foreground">Its last usable date has passed.</p> : null}
      {lot.needs_review ? <p className="text-warning">The history of this credit cannot be traced exactly, so it needs HR&apos;s review before it can be extended.</p> : null}
      {saved ? <Alert>{saved}</Alert> : null}
      {canManage && mode === null ? (
        <div className="flex flex-wrap gap-2">
          {lot.state === "on_hold"
            ? <Button type="button" size="sm" variant="outline" onClick={() => open("release")}>Release the hold</Button>
            : lot.state === "no_date" ? null
              : <Button type="button" size="sm" variant="outline" onClick={() => open("hold")}>Put on hold</Button>}
          {lot.expiry_date && !lot.needs_review ? <Button type="button" size="sm" variant="outline" onClick={() => open("extend")}>Extend</Button> : null}
        </div>
      ) : null}
      {canManage && mode !== null ? (
        <div className="space-y-2 rounded-md border p-3">
          {mode === "extend" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-date`}>New expiry date (the first date the credit can no longer be used; the last usable date is the day before)</Label>
              <Input id={`${uid}-date`} type="date" value={newDate} min={lot.expiry_date ?? undefined} onChange={(e) => setNewDate(e.target.value)} />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={`${uid}-text`}>{label}</Label>
            <Input id={`${uid}-text`} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} />
          </div>
          {error ? <Alert variant="destructive">{error} What you entered is still here.</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={pending || text.trim() === "" || (mode === "extend" && newDate === "")} onClick={save}>
              {pending ? "Saving…" : mode === "hold" ? "Put on hold" : mode === "release" ? "Release the hold" : "Record the extension"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Leave tab of the employee profile (HR Batch 1): the person's Recovery Leave credits that still hold days, each with its last usable date, and the credits
 * with no date listed apart. An HR Admin of the company can put a disputed credit on hold, release it, and record a documented extension. `null` = the read
 * failed (said, never shown as no credits).
 */
export function RecoveryCreditsCard({ lots, canManage, retryHref }: { lots: RecoveryCreditLot[] | null; canManage: boolean; retryHref: string }) {
  if (lots === null) return <LoadError what="the Recovery Leave credits" retryHref={retryHref} note="This is a problem loading the information, not an empty list." />;
  if (lots.length === 0) return null;
  const dated = lots.filter((l) => l.final_usable_date !== null);
  const undated = lots.filter((l) => l.final_usable_date === null);
  const sum = (state: RecoveryCreditLot["state"]) => lots.filter((l) => l.state === state).reduce((n, l) => n + Number(l.days_remaining), 0);
  const waiting = waitingParts({ onHold: sum("on_hold"), undated: sum("no_date") });
  return (
    <Card data-testid="recovery-credits-card">
      <CardHeader><CardTitle className="text-base">Recovery Leave credits</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        {waiting !== "" ? (
          <Alert variant="warning" data-testid="recovery-credits-waiting">
            Waiting for HR review: {waiting}. These days are not used by a leave request and do not expire until HR has reviewed them.
            {canManage ? " Review them here: release a hold with how the review ended, record a documented extension, or record the verified dates of a credit with no date under Confirm leave balances on this page." : " An HR Admin of the company reviews them."}
          </Alert>
        ) : null}
        {dated.length > 0 ? <ul className="divide-y divide-border" data-testid="recovery-credits-dated">{dated.map((l) => <CreditRow key={l.credit_id} lot={l} canManage={canManage} />)}</ul> : null}
        {undated.length > 0 ? (
          <div className="space-y-1" data-testid="recovery-credits-undated">
            <p className="font-medium">Credits with no last usable date recorded</p>
            <p className="text-muted-foreground">No date is shown because none is recorded. These cannot be used, extended or put on hold until their verified dates are recorded.</p>
            <ul className="divide-y divide-border">{undated.map((l) => <CreditRow key={l.credit_id} lot={l} canManage={canManage} />)}</ul>
          </div>
        ) : null}
        {canManage ? <p className="text-muted-foreground">You cannot change your own credits: another HR Admin of the company does that.</p> : null}
      </CardContent>
    </Card>
  );
}
