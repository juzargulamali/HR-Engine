import Link from "next/link";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { PERSONAL_CORRECTION_CATEGORY_LABELS, PERSONAL_CORRECTION_TOOL, parsePersonalCorrectionLinks, parsePersonalCorrections, personalCorrectionStatusText, type PersonalCorrection, type PersonalCorrectionLink } from "@/lib/hr/personal-corrections";
import { ArrangePersonalCorrectionReviewer, DecidePersonalCorrection, LinkPersonalCorrection } from "./personal-correction-controls";

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

type Person = { id: string; name: string; company_id: string };
/** Per approved request the person may link: the recorded changes that can close it. `null` = that list could not be loaded. */
type Links = Record<string, PersonalCorrectionLink[] | null>;
import { personalCorrectionIsMine } from "./work";

export type PersonalCorrectionsLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; mine: PersonalCorrection[]; people: Person[]; peopleFailed: boolean; links?: Links };

/**
 * The reads for the section, made by the page: the requests this person has a part in and, only when one needs a reviewer arranged, the
 * people who can be named (the database decides who is eligible when the name is saved). "absent" = not installed in this environment
 * (nothing can be waiting); "failed" = the read failed (said on the page, never shown as nothing waiting).
 */
export async function loadPersonalCorrectionsToActOn(supabase: Awaited<ReturnType<typeof createClient>>): Promise<PersonalCorrectionsLoad> {
  const { data, error } = await supabase.rpc("list_personal_corrections");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const all = error ? null : parsePersonalCorrections(data);
  if (all === null) return { state: "failed" };
  const mine = all.filter((c) => c.my_part === "decide" || c.my_part === "arrange" || c.my_part === "apply");
  const arrangeCompanies = [...new Set(mine.filter((c) => c.my_part === "arrange").map((c) => c.company_id))];
  let people: Person[] = [];
  let peopleFailed = false;
  if (arrangeCompanies.length > 0) {
    const res = await supabase.from("employees").select("id, first_name, last_name, company_id").in("company_id", arrangeCompanies).is("deleted_at", null).neq("employment_status", "terminated").order("first_name");
    if (res.error) peopleFailed = true;
    else people = (res.data ?? []).map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}`, company_id: e.company_id }));
  }
  // For each approved request this person may link: the completed changes the database will accept as the correction (never a typed note).
  const links: Links = {};
  for (const c of mine.filter((x) => x.my_part === "apply")) {
    const res = await supabase.rpc("list_personal_correction_links", { p_request_id: c.id });
    links[c.id] = res.error ? null : parsePersonalCorrectionLinks(res.data);
  }
  return { state: "ok", mine, people, peopleFailed, links };
}

/**
 * A small section of the Approvals page: corrections an HR or Finance colleague asked for on their OWN record, where the signed-in person
 * has a part: they decide it (they are the colleague's current reporting manager or the named reviewer), they can name a reviewer (another
 * HR Admin of the company), or they can make the approved correction and link it. Drawn only when there is something to act on, or when
 * the read failed (which is said, never shown as nothing waiting). The reviewer sees the case itself and nothing wider.
 */
export function PersonalCorrectionsSection({ load }: { load: PersonalCorrectionsLoad }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Corrections to a colleague&apos;s own record</CardTitle></CardHeader>
        <CardContent><LoadError what="the correction requests" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  const { mine, people, peopleFailed } = load;
  const links = load.links ?? {};
  if (mine.length === 0) return null;

  const part = (c: PersonalCorrection) =>
    c.my_part === "decide" ? "You decide this request."
      : c.my_part === "arrange" ? (c.route_state === "needs_reviewer" ? "It needs a reviewer. You can name one; you do not decide it." : "It is with its reviewer. You can name a different reviewer if they are unavailable; you do not decide it.")
        : "Approved. Make the correction with the usual tool, then link the recorded change here. The approval alone changes nothing.";

  return (
    <Card data-testid="personal-corrections-section">
      <CardHeader><CardTitle>Corrections to a colleague&apos;s own record</CardTitle></CardHeader>
      <CardContent>
        <ul className="space-y-4">
          {mine.map((c) => (
            <li key={c.id} data-actionable={personalCorrectionIsMine(c) || undefined} className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid={`personal-correction-${c.id}`}>
              <p className="font-medium">
                {c.requester_name ?? "A colleague"} · {c.subject}{" "}
                <span className="font-normal text-muted-foreground">· {PERSONAL_CORRECTION_CATEGORY_LABELS[c.category] ?? c.category}{c.company_name ? ` · ${c.company_name}` : ""}</span>
              </p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">Recorded now</dt><dd>{c.current_value}</dd>
                <dt className="text-muted-foreground">Asked for</dt><dd>{c.proposed_value}</dd>
                <dt className="text-muted-foreground">Difference</dt><dd>{c.difference ?? "Not stated"}</dd>
                <dt className="text-muted-foreground">Takes effect</dt><dd>{longDate(c.effective_date)}</dd>
                <dt className="text-muted-foreground">Reason</dt><dd>{c.reason}</dd>
                <dt className="text-muted-foreground">Status</dt><dd>{personalCorrectionStatusText(c)}{c.responsible ? ` · Responsible: ${c.responsible}` : ""}</dd>
                <dt className="text-muted-foreground">Next step</dt><dd>{c.next_step}</dd>
              </dl>
              <p className="text-muted-foreground">{part(c)}</p>
              {c.my_part === "decide" ? <DecidePersonalCorrection requestId={c.id} /> : null}
              {c.my_part === "arrange" ? <ArrangePersonalCorrectionReviewer requestId={c.id} people={people.filter((p) => p.company_id === c.company_id && p.id !== c.employee_id)} peopleFailed={peopleFailed} /> : null}
              {c.my_part === "apply" ? (
                <>
                  <p><Link href={`/employees/${c.employee_id}`} className="font-medium underline underline-offset-2">Open {c.requester_name ?? "the employee"}&apos;s record</Link> to make the correction.</p>
                  <LinkPersonalCorrection requestId={c.id} links={c.id in links ? links[c.id]! : null} tool={PERSONAL_CORRECTION_TOOL[c.category] ?? "Make the correction on the employee's record."} />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
