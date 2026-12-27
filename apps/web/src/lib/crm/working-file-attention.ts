import { attentionLine, fileUseOf } from "./working-file-status";

// A minimal structural shape (the query builder is far deeper than this code needs); the real client is passed through `as unknown as AttentionClient` at the one call site.
type Rows = PromiseLike<{ data: unknown; error: unknown }>;
type Filter = Rows & { in: (c: string, v: string[]) => Filter; eq: (c: string, v: string) => Filter };
export type AttentionClient = { rpc: (fn: string, args: object) => Rows; from: (t: string) => { select: (c: string) => Filter } };

/** After a successful Sales check: the files whose recorded status now needs a person (changed or missing), by name, each with the next step at that file. DATABASE reads only (the check itself already recorded what Microsoft
 *  showed). A failed read returns "failed": the caller says the last known status is kept, never "nothing needs attention". */
export async function attentionFiles(client: AttentionClient, opportunityId: string): Promise<{ name: string; what: string }[] | "failed"> {
  try {
    const st = await client.rpc("crm_file_cloud_states", { p_opportunity: opportunityId });
    if (st.error || !Array.isArray(st.data)) return "failed";
    const hit = (st.data as { file_id: string; state: string }[]).filter((x) => x.state === "changed" || x.state === "missing"); if (!hit.length) return [];
    const ids = hit.map((x) => x.file_id);
    // A failed or partial read of the file rows or the checklist never turns into "nothing needs attention" and never into "not linked": the file is still listed, with its use unconfirmed (the server keeps it strict).
    const [files, reqs] = await Promise.all([client.from("crm_files").select("id, label, original_name, purpose").in("id", ids), client.from("crm_file_requests").select("file_id").eq("opportunity_id", opportunityId).in("file_id", ids)]);
    const linked = new Set(((reqs.data ?? []) as { file_id: string }[]).map((r) => r.file_id)); const byId = new Map(((files.error ? [] : files.data ?? []) as { id: string; label: string | null; original_name: string | null; purpose: string | null }[]).map((f) => [f.id, f]));
    return hit.flatMap((x) => { const f = byId.get(x.file_id); const what = attentionLine(x.state as "changed" | "missing", f ? fileUseOf(f.purpose, reqs.error ? "unconfirmed" : linked.has(f.id) ? "linked" : "none") : "unconfirmed"); return what ? [{ name: f?.label ?? f?.original_name ?? "A file", what }] : []; });
  } catch { return "failed"; }
}
