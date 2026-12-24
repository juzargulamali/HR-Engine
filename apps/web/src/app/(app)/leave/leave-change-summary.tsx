import { leaveChangeAsk, leaveChangeEffect, leaveChangeOutcome, leaveChangeWaitingLine, leaveChargeLine, type LeaveChangeState } from "@/lib/leave/change";

/**
 * Under an approved (or once-approved) leave request: the days first booked, the days returned and what is still charged, the change
 * that is waiting and who has it, and how earlier asks ended. Read-only; the figures are the database's.
 */
export function LeaveChangeSummary({ state, viewer }: { state: LeaveChangeState; viewer: "requester" | "other" }) {
  const waiting = state.openChange ? leaveChangeWaitingLine(state.openChange, viewer) : null;
  const showFigures = state.chargedDays > 0 || state.returnedDays > 0 || state.openChange !== null || state.history.length > 0;
  if (!showFigures) return null;
  return (
    <div className="space-y-0.5" data-testid={`leave-change-summary-${state.requestId}`}>
      <p className="text-sm tabular-nums" data-testid="leave-charge-line">{leaveChargeLine(state)}</p>
      {state.openChange ? (
        <>
          <p className="text-sm" data-testid="leave-change-ask">Asked: {leaveChangeAsk(state.openChange)}</p>
          {state.openChange.status === "waiting_manager" ? <p className="text-sm text-muted-foreground">{leaveChangeEffect(state.openChange)}</p> : null}
          {waiting ? <p className={waiting.tone === "warning" ? "text-sm text-warning" : "text-sm"} data-testid="leave-change-waiting">{waiting.text}</p> : null}
        </>
      ) : null}
      {state.history.slice(0, 3).map((h) => {
        const line = leaveChangeOutcome(h);
        return line ? <p key={h.id} className="text-sm text-muted-foreground" data-testid="leave-change-outcome">{line}</p> : null;
      })}
    </div>
  );
}
