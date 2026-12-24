"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { openMarketingHandoff } from "@/lib/actions/fm2Accountability";
import type { FileChoice, Person } from "./action-dialog";

/** The project manager hands explicitly chosen, cleared project files to one named member for marketing review. Nothing is shared by default, no role or permission is created and no notice is sent; the database refuses a restricted or removed file. */
export function Fm2MarketingHandoff({ projectId, people, files }: { projectId: string; people: Person[]; files: FileChoice[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<string[]>([]);
  const [owner, setOwner] = useState("");
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  if (!files.length || !people.length) return null;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const go = () => start(async () => {
    setMsg(null);
    const r = await openMarketingHandoff({ projectId, fileIds: picked, ownerId: owner });
    setMsg(r.error ? { text: r.error, bad: true } : { text: "Handed over for marketing review.", bad: false });
    if (!r.error) { setPicked([]); router.refresh(); }
  });
  return (
    <details className="rounded-md border p-3 text-sm" data-testid="fm2-handoff">
      <summary className="cursor-pointer font-medium">Hand files to marketing review</summary>
      <div className="mt-2 space-y-3">
        <p className="text-xs text-muted-foreground">Only files you choose here, and only cleared project files. Restricted files are refused. No notice is sent; the person sees it in their files list.</p>
        <div className="space-y-1"><Label htmlFor="fm2-handoff-owner">Who reviews</Label><Select id="fm2-handoff-owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Choose a project member</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></div>
        <ul className="max-h-48 space-y-1 overflow-auto">{files.slice(0, 50).map((f) => <li key={f.id}><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={picked.includes(f.id)} onChange={() => toggle(f.id)} /><span className="min-w-0 break-words">{f.name}</span></label></li>)}</ul>
        {msg ? <Alert variant={msg.bad ? "destructive" : undefined} role={msg.bad ? "alert" : "status"} data-testid="fm2-handoff-msg">{msg.text}</Alert> : null}
        <Button type="button" size="sm" disabled={pending || !owner || picked.length === 0} onClick={go}>Hand over {picked.length ? `(${picked.length})` : ""}</Button>
      </div>
    </details>
  );
}
