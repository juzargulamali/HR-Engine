import { fm2ExceptionText } from "@/lib/fm2/model";
import { FM2_EXCEPTION_CODES, type Fm2ExceptionCode } from "@/lib/fm2/types";

/** Counts of items that need attention, by reason. Counts are the server's whole-list numbers; nothing is invented when there are none. */
export function Fm2ExceptionStrip({ counts }: { counts: Record<Fm2ExceptionCode, number> }) {
  const shown = FM2_EXCEPTION_CODES.filter((c) => counts[c] > 0);
  if (!shown.length) return <p className="text-xs text-muted-foreground" data-testid="fm2-strip-none">Nothing needs attention.</p>;
  return <ul className="flex flex-wrap gap-1.5 text-xs" aria-label="Needs attention" data-testid="fm2-strip">{shown.map((c) => <li key={c} className="rounded-full border px-2 py-0.5" data-testid={`fm2-count-${c}`}><span className="tabular-nums font-medium">{counts[c]}</span> {fm2ExceptionText(c)}</li>)}</ul>;
}
