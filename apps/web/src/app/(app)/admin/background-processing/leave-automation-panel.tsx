"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { enableLeaveAutomation, pauseLeaveAutomation, reviewLeaveAutomation } from "@/lib/actions/leaveAutomation";
import type { JobKey } from "@/lib/cron/automationJob";
import { checksLine, effectLine, excludedLines, JOB_LABEL, JOB_PLAIN, rowText } from "@/lib/leaveAutomation/wording";
import type { ChecksView, ReviewView, RowView } from "@/lib/leaveAutomation/types";

const JOB_ORDER: JobKey[] = ["leave_accrual", "comp_day_expiry"];
const TONE: Record<string, string> = {
  off: "bg-secondary text-secondary-foreground",
  on: "bg-success/15 text-success",
  warn: "bg-warning/15 text-warning",
  unknown: "bg-secondary text-muted-foreground",
};

/**
 * The owner's Leave automation controls: two rows, one Review per job, one deliberate Enable per job, Pause while on. Plain words, aggregate counts only. Nothing here posts leave.
 * Double-click safe: one request is in flight per job at a time, and each intent carries ONE request id that is reused on a retry after a failure (the database treats it as the
 * idempotency key, so a lost response can never be applied twice or undo a later pause).
 */
export function LeaveAutomationPanel({ rows, checks }: { rows: Record<JobKey, RowView>; checks: ChecksView | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [views, setViews] = useState<Partial<Record<JobKey, ReviewView>>>({});
  const [messages, setMessages] = useState<Partial<Record<JobKey, { tone: "info" | "error"; text: string }>>>({});
  const [busy, setBusy] = useState<Partial<Record<JobKey, boolean>>>({});
  const ids = useRef<Record<string, string>>({});
  const inFlight = useRef<Record<string, boolean>>({});

  const requestId = (job: JobKey, kind: "enable" | "pause") => (ids.current[`${job}:${kind}`] ??= crypto.randomUUID());
  const forget = (job: JobKey, kind: "enable" | "pause") => delete ids.current[`${job}:${kind}`];
  const say = (job: JobKey, tone: "info" | "error", text: string) => setMessages((m) => ({ ...m, [job]: { tone, text } }));
  const guard = (job: JobKey, fn: () => Promise<void>) => {
    if (inFlight.current[job]) return; // a second click while one is running does nothing
    inFlight.current[job] = true;
    setBusy((b) => ({ ...b, [job]: true }));
    startTransition(async () => {
      try {
        await fn();
      } catch {
        // The browser-to-server request itself failed (lost connection, server error): whatever the owner was looking at is stale, the real state is re-read, and nothing is retried automatically.
        // The same request id is kept, so pressing the button again is a safe retry of the same request.
        dropReview(job);
        say(job, "error", "The request did not get through, so we could not confirm what happened. The status below is re-read. Press Review before trying again; Pause is always available.");
        router.refresh();
      } finally {
        inFlight.current[job] = false;
        setBusy((b) => ({ ...b, [job]: false }));
      }
    });
  };

  const review = (job: JobKey) =>
    guard(job, async () => {
      say(job, "info", "");
      const res = await reviewLeaveAutomation({ job });
      if (res.status === "ok") setViews((v) => ({ ...v, [job]: res.view }));
      else if (res.status === "review_again") {
        setViews((v) => ({ ...v, [job]: res.view ?? undefined }));
        say(job, "info", res.view ? res.message : `${res.message} Press Review again.`);
      } else if (res.status === "denied") {
        dropReview(job);
        say(job, "error", "Only the system owner can do this.");
      } else {
        dropReview(job); // a failed re-review: the earlier summary is stale, so no Enable stays on screen
        say(job, "error", res.message);
      }
    });

  /** After a failed or uncertain request the review that Enable belonged to is stale: it is dropped (no Enable until Review is pressed again) and the authoritative state is re-read. */
  const dropReview = (job: JobKey) => setViews((v) => ({ ...v, [job]: undefined }));

  const enable = (job: JobKey) => {
    const view = views[job];
    if (!view) return;
    guard(job, async () => {
      const res = await enableLeaveAutomation({ job, stateVersion: view.stateVersion, readinessFingerprint: view.readinessFingerprint, reviewHash: view.review.effectHash, requestId: requestId(job, "enable") });
      if (res.status === "failed") {
        dropReview(job);
        return say(job, "error", `${res.message} Press Review again.`); // keep the request id: nothing definite is known
      }
      if (res.status === "uncertain") {
        // Only when the state could not be read is the same request id kept (a retry is then the same request); a read answer, on or off, settles this one.
        if (res.now !== "unknown") forget(job, "enable");
        dropReview(job);
        say(job, res.now === "on" ? "info" : "error", res.message);
        router.refresh();
        return;
      }
      forget(job, "enable");
      if (res.status === "enabled" || res.status === "already_on") {
        dropReview(job);
        say(job, "info", res.replayed ? "That request was already handled: the job is already on." : "Switched on. Nothing is posted until the next scheduled run.");
        router.refresh();
      } else if (res.status === "review_again") {
        setViews((v) => ({ ...v, [job]: res.view ?? undefined }));
        say(job, "info", res.view ? res.message : `${res.message} Press Review again.`);
      } else if (res.status === "not_ready") {
        dropReview(job);
        say(job, "error", `${res.reasons.length ? res.reasons.join(" ") : "This is not ready to switch on yet."} Press Review again once it is fixed.`);
      } else {
        dropReview(job);
        say(job, "error", "Only the system owner can do this.");
      }
    });
  };

  const pause = (job: JobKey) =>
    guard(job, async () => {
      const res = await pauseLeaveAutomation({ job, requestId: requestId(job, "pause") });
      if (res.status === "failed") return say(job, "error", res.message);
      if (res.status === "uncertain") {
        if (res.now !== "unknown") forget(job, "pause");
        dropReview(job);
        say(job, res.now === "off" ? "info" : "error", res.message);
        router.refresh();
        return;
      }
      forget(job, "pause");
      if (res.status === "denied") { dropReview(job); return say(job, "error", "Only the system owner can do this."); }
      dropReview(job);
      say(job, "info", res.status === "paused" ? "Paused. Nothing more will be posted; what was already posted stays." : "Already off.");
      router.refresh();
    });

  return (
    <div className="space-y-3" data-testid="leave-automation-rows">
      {checks ? (
        <p className="text-sm font-medium" data-testid="leave-automation-checks">
          {checksLine(checks)}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="leave-automation-checks-failed">Could not load how many employees are checked.</p>
      )}
      {JOB_ORDER.map((job) => {
        const row = rows[job];
        const text = rowText(row, checks);
        const view = views[job];
        const message = messages[job];
        const isBusy = !!busy[job] || pending;
        const enabled = row.status?.enabled === true;
        return (
          <section key={job} className="rounded-md border border-border p-3 sm:p-4" data-testid={`leave-automation-row-${job}`} aria-labelledby={`la-${job}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <h3 id={`la-${job}`} className="text-base font-semibold">{JOB_LABEL[job]}</h3>
                <p className="text-sm text-muted-foreground">{JOB_PLAIN[job]}</p>
                <p className="text-sm" data-testid={`leave-automation-status-${job}`}>
                  <span className={`mr-2 inline-block rounded px-2 py-0.5 text-xs font-semibold ${TONE[text.tone]}`}>{text.chip}</span>
                  {text.line}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                {!enabled && row.status ? (
                  <Button type="button" variant="outline" className="min-h-11 in-[.os-signature]:pointer-coarse:min-h-[44px] sm:min-h-9" disabled={isBusy} onClick={() => review(job)} data-testid={`leave-automation-review-${job}`}>
                    {busy[job] && !view ? "Checking…" : view ? "Review again" : row.status.paused ? "Review to resume" : "Review"}
                  </Button>
                ) : null}
                {enabled || !row.status ? (
                  <Button type="button" variant="outline" className="min-h-11 in-[.os-signature]:pointer-coarse:min-h-[44px] sm:min-h-9" disabled={isBusy} onClick={() => pause(job)} data-testid={`leave-automation-pause-${job}`}>
                    {busy[job] ? "Working…" : "Pause"}
                  </Button>
                ) : null}
              </div>
            </div>
            {message && message.text ? (
              <p className={`mt-2 text-sm ${message.tone === "error" ? "text-destructive" : "text-muted-foreground"}`} role={message.tone === "error" ? "alert" : "status"} data-testid={`leave-automation-message-${job}`}>
                {message.text}
              </p>
            ) : null}
            {view && !enabled ? (
              <div className="mt-3 space-y-2 border-t border-border pt-3 text-sm" data-testid={`leave-automation-review-panel-${job}`}>
                <p className="font-medium">{effectLine(view)}</p>
                {view.review.held.length > 0 ? (
                  <div>
                    <p className="font-medium">Held, not changed ({view.review.heldTotal}):</p>
                    <ul className="list-disc pl-5">
                      {view.review.held.map((g) => (
                        <li key={g.code}>{g.count} {g.text}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {excludedLines(view).length > 0 ? (
                  <ul className="list-disc pl-5 text-muted-foreground" data-testid={`leave-automation-excluded-${job}`}>
                    {excludedLines(view).map((l) => <li key={l}>{l}</li>)}
                  </ul>
                ) : null}
                {view.needsSetup.length > 0 ? (
                  <p className="text-warning" data-testid={`leave-automation-setup-${job}`}>Needs setup: {view.needsSetup.join(" ")}</p>
                ) : null}
                {!view.ready ? (
                  <p className="text-muted-foreground" data-testid={`leave-automation-reasons-${job}`}>Not ready to switch on yet. {view.reasons.join(" ")}</p>
                ) : null}
                {view.ready ? (
                  <Button type="button" className="min-h-11 in-[.os-signature]:pointer-coarse:min-h-[44px] w-full sm:min-h-9 sm:w-auto" disabled={isBusy} onClick={() => enable(job)} data-testid={`leave-automation-enable-${job}`}>
                  {busy[job] ? "Working…" : row.status?.paused ? "Resume" : "Enable"}
                </Button>
                ) : null}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
