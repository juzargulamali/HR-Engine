"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import type { RoundAState } from "@/lib/actions/roundA";
import { getWriteState, lostSave, useLostSave, type LostSave } from "@/lib/pwa/write-tracker";

/** A lost connection says so on the form instead of replacing the page, and what was typed stays: the form is sent from onSubmit, so React does not reset it. */
export function useSafeForm(server: (prev: RoundAState, data: FormData) => Promise<RoundAState>, what: string, confirmText?: string) {
  const [state, dispatch, pending] = useActionState(async (prev: RoundAState & { lost?: LostSave }, data: FormData): Promise<RoundAState & { lost?: LostSave }> => {
    const before = getWriteState().holdId;
    try {
      return await server(prev, data);
    } catch {
      return { error: null, done: null, lost: lostSave(what, before) };
    }
  }, { error: null, done: null });
  const status = useLostSave(state.lost ?? null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (confirmText && !window.confirm(confirmText)) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(e.currentTarget);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    startTransition(() => dispatch(data));
  };
  return [state.lost ? { error: status?.text ?? null, done: null } : state, submit, pending] as const;
}
