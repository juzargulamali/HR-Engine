"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { shareProjectFile, withdrawFileShare } from "@/lib/actions/projectFileGovernance";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export type ShareFileChoice = { id: string; name: string };
export type ShareRow = { shareId: string; fileId: string; fileName: string; recipient: string; revision: string; expiresAt: string; state: string; revokePending: boolean };
const STATE: Record<string, string> = { active: "Active", pending: "Not confirmed", withdrawn: "Ended", failed: "Not shared", expired: "Expired" };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** The share form (file, recipient, preview, Share), the address shown once, and the history with End sharing. One attempt keeps one key, so pressing "Try again" after an unclear answer never sends a second invitation. */
export function ShareFileForm({ projectId, files, history, historyFailed = false, canShare }: { projectId: string; files: ShareFileChoice[]; history: ShareRow[]; historyFailed?: boolean; canShare: boolean }) {
  const router = useRouter();
  const [fileId, setFileId] = useState(""); const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false); const [step, setStep] = useState<"edit" | "review">("edit");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null); const [address, setAddress] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const file = files.find((f) => f.id === fileId); const [ends] = useState(() => new Date(Date.now() + 7 * 86400_000).toISOString());
  const valid = Boolean(file) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who.trim());
  async function send() {
    setBusy(true); setMsg(null); setAddress(null);
    const r = await shareProjectFile(projectId, fileId, who.trim(), key);
    setBusy(false);
    if (r.error !== null) { setMsg({ ok: false, text: r.error }); return; }
    setMsg({ ok: !r.unclear, text: r.message }); setAddress(r.address);
    if (!r.unclear) { setStep("edit"); setWho(""); setFileId(""); setKey(crypto.randomUUID()); router.refresh(); }
  }
  return (
    <div className="space-y-4">
      {canShare ? (
        <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (valid) setStep("review"); }}>
          <label className="grid gap-1 text-os-ui">File
            <select className="h-10 rounded-md border border-border bg-background px-2" value={fileId} onChange={(e) => { setFileId(e.target.value); setStep("edit"); }} aria-label="File to share">
              <option value="">Choose a file</option>{files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-os-ui">Recipient e-mail
            <Input type="email" value={who} onChange={(e) => { setWho(e.target.value); setStep("edit"); }} autoComplete="off" aria-label="Recipient e-mail" />
          </label>
          <Button type="submit" variant="outline" disabled={!valid || busy}>Review</Button>
        </form>
      ) : null}
      {step === "review" && file ? (
        <div className="rounded-md border border-border p-3 text-os-ui" role="region" aria-label="Review before sharing">
          <p><strong className="break-words">{who.trim().toLowerCase()}</strong> will be able to view <strong className="break-words">{file.name}</strong> only, until {day(ends)}. They see a copy of the version saved now. Nobody else can open the link.</p>
          <div className="mt-2 flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={send}>{busy ? "Sharing…" : "Share"}</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setStep("edit")}>Change</Button></div>
        </div>
      ) : null}
      {msg ? <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-os-ui" : "text-os-ui text-destructive"}>{msg.text}{!msg.ok && msg.text.includes("Try again") ? <> <Button type="button" size="sm" variant="outline" disabled={busy} onClick={send}>Try again</Button></> : null}</p> : null}
      {address ? <p className="break-all rounded-md bg-muted p-2 text-os-ui">Link for {who || "the recipient"}, shown once: <span className="select-all">{address}</span></p> : null}
      {historyFailed ? null : history.length === 0 ? <p className="text-os-ui text-muted-foreground">Nothing has been shared outside the company.</p> : (
        <ul className="divide-y divide-border rounded-md border border-border" aria-label="Sharing history">
          {history.map((s) => <ShareItem key={s.shareId} projectId={projectId} s={s} others={history.filter((x) => x.shareId !== s.shareId && x.state === "active" && x.recipient === s.recipient && x.fileId === s.fileId).length} />)}
        </ul>
      )}
    </div>
  );
}

function ShareItem({ projectId, s, others }: { projectId: string; s: ShareRow; others: number }) {
  const router = useRouter(); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const live = s.state === "active" || s.state === "pending";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
      <span className="min-w-0"><span className="block break-words font-medium">{s.fileName}</span>
        <span className="text-os-ui text-muted-foreground">{s.recipient} · {STATE[s.state] ?? s.state} · to {day(s.expiresAt)}{s.revokePending ? " · link removal waiting" : ""}{others > 0 && s.state !== "active" ? ` · ${others === 1 ? "another link" : `${others} other links`} to this person still work` : others > 0 ? ` · ${others === 1 ? "another link" : `${others} other links`} to this person also work` : ""}</span></span>
      <span className="inline-flex flex-col items-start gap-1">
        {live || s.revokePending ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`End sharing of ${s.fileName} with ${s.recipient}`} onClick={async () => {
            setBusy(true); setMsg(null); const r = await withdrawFileShare(projectId, s.shareId); setBusy(false);
            if (r.error !== null) return setMsg({ ok: false, text: r.error }); setMsg({ ok: true, text: r.message }); router.refresh();
          }}>{busy ? "Ending…" : "End sharing"}</Button>
        ) : null}
        {msg ? <span role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-os-ui text-muted-foreground" : "text-os-ui text-destructive"}>{msg.text}</span> : null}
      </span>
    </li>
  );
}
