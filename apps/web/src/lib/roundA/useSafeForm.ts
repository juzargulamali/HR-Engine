"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import type { RoundAState } from "@/lib/actions/roundA";
import { interruptedSaveMessage } from "@/lib/pwa/write-tracker";

/** A lost connection says so on the form instead of replacing the page, and what was typed stays: the form is sent from onSubmit, so React does not reset it. */
export function useSafeForm(server: (prev: RoundAState, data: FormData) => Promise<RoundAState>, what: string, confirmText?: string) {
  const [state, dispatch, pending] = useActionState(async (prev: RoundAState, data: FormData): Promise<RoundAState> => {
    try {
      return await server(prev, data);
    } catch {
      return { error: interruptedSaveMessage(what) || `We could not confirm whether ${what} was saved. Reload the page and check before trying again.`, done: null };
    }
  }, { error: null, done: null });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (confirmText && !window.confirm(confirmText)) return;
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(e.currentTarget);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    startTransition(() => dispatch(data));
  };
  return [state, submit, pending] as const;
}
