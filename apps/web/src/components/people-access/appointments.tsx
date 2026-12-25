"use client";

import { startTransition, useActionState, useState, useTransition, type FormEvent } from "react";
import { appointExecutive, endAppointment } from "@/lib/actions/appointments";
import type { ActionState } from "@/lib/actions/companies";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

const initial: ActionState = { error: null };

export function AppointForm({ people, companies }: { people: { id: string; name: string }[]; companies: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(appointExecutive, initial);
  const [done, setDone] = useState(false);
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setDone(false);
    startTransition(async () => { await action(data); setDone(true); });
  };
  return (
    <form onSubmit={send} className="space-y-4" aria-label="Appoint a country CEO or CTO">
      <div className="space-y-1.5"><Label htmlFor="ap-user">Person</Label>
        <Select id="ap-user" name="userId" defaultValue="" required><option value="" disabled>Select…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></div>
      <div className="space-y-1.5"><Label htmlFor="ap-role">Post</Label>
        <Select id="ap-role" name="role" defaultValue="" required><option value="" disabled>Select…</option><option value="ceo">CEO of one company</option><option value="cto">CTO of one company</option></Select></div>
      <div className="space-y-1.5"><Label htmlFor="ap-co">Company</Label>
        <Select id="ap-co" name="companyId" defaultValue="" required><option value="" disabled>Select a company…</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <p className="text-xs text-muted-foreground">A country appointment is for one named company. It gives no global rights and no access to any other company.</p></div>
      {state.error ? <Alert variant="destructive">{state.error}</Alert> : done && !pending ? <Alert>Appointed. It is listed below.</Alert> : null}
      <Button type="submit" disabled={pending}>{pending ? "Appointing…" : "Appoint"}</Button>
    </form>
  );
}

export function EndAppointmentButton({ grantId, label }: { grantId: string; label: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <Button type="button" variant="outline" size="sm" disabled={pending} aria-label={`End appointment: ${label}`}
        onClick={() => { if (!window.confirm(`End this appointment? ${label}`)) return; start(async () => setError((await endAppointment(grantId)).error)); }}>
        {pending ? "Ending…" : "End appointment"}
      </Button>
      {error ? <p className="max-w-[240px] text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
