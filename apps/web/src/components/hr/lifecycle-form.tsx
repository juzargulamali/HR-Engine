"use client";

import { useActionState, useId, useState } from "react";
import { lifecycleStep, type LifecycleState } from "@/lib/actions/lifecycle";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export interface Field {
  name: string;
  label: string;
  type?: "text" | "date" | "number" | "textarea" | "select" | "checkbox" | "datetime-local";
  options?: readonly { value: string; label: string }[];
  required?: boolean;
  value?: string | number;
  hint?: string;
  min?: string | number;
  max?: string | number;
  /** Shown only while the named select holds one of these values. */
  when?: { field: string; in: readonly string[] };
}

const initial: LifecycleState = { error: null };

/**
 * One labelled form for one step. What was typed stays after a refusal; the answer (saved, or why nothing was saved) is read out to a screen reader.
 */
export function LifecycleForm({ step, hidden = {}, fields = [], submit, label, variant = "default", testId }: {
  step: string; hidden?: Record<string, string | number>; fields?: readonly Field[]; submit: string; label?: string; variant?: "default" | "outline"; testId?: string;
}) {
  const [state, action, pending] = useActionState(lifecycleStep, initial);
  const uid = useId();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const current = (name: string) => picked[name] ?? state.values?.[name] ?? String(fields.find((f) => f.name === name)?.value ?? "");
  return (
    <form action={action} className="space-y-3" aria-label={label ?? submit} data-testid={testId ?? `lc-${step}`}>
      <input type="hidden" name="step" value={step} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {fields.filter((f) => !f.when || f.when.in.includes(current(f.when.field))).map((f) => {
        const id = `${uid}-${f.name}`;
        const value = state.values?.[f.name] ?? (f.value === undefined ? "" : String(f.value));
        if (f.type === "checkbox") {
          return (
            <label key={`${f.name}-${value}`} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name={f.name} value="1" defaultChecked={value === "1"} className="h-4 w-4" />
              <span>{f.label}</span>
            </label>
          );
        }
        return (
          <div key={`${f.name}-${state.values ? "typed" : "first"}`} className="space-y-1.5">
            <Label htmlFor={id}>{f.label}</Label>
            {f.type === "textarea" ? (
              <Textarea id={id} name={f.name} rows={2} maxLength={1000} required={f.required} defaultValue={value} />
            ) : f.type === "select" ? (
              <Select id={id} name={f.name} required={f.required} defaultValue={value} className="min-h-11" onChange={(e) => setPicked((p) => ({ ...p, [f.name]: e.target.value }))}>
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            ) : (
              <Input id={id} name={f.name} type={f.type ?? "text"} required={f.required} defaultValue={value} min={f.min} max={f.max} step={f.type === "number" ? "any" : undefined} className="min-h-11" />
            )}
            {f.hint ? <p className="text-sm text-muted-foreground">{f.hint}</p> : null}
          </div>
        );
      })}
      {state.error ? <Alert variant="destructive" role="alert">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success" role="status">{state.ok}</Alert> : null}
      <Button type="submit" size="sm" variant={variant} className="min-h-11" disabled={pending}>{pending ? "Saving…" : submit}</Button>
    </form>
  );
}
