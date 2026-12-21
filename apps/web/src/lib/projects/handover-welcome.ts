/**
 * The note shown when a project is opened straight from an accepted handover (`?from=handover`). It is guidance, so it is shown only to the
 * person who can act on it and only while the step it names is still to do: a manager, on an open project, whose plan has no activation yet.
 * From information the page has already loaded; pure.
 */
export type HandoverWelcome = "bring_in" | "first_activation" | null;

export function handoverWelcome(i: { fromHandover: boolean; canManage: boolean; readOnly: boolean; activations: number; pendingTechnologies: number }): HandoverWelcome {
  if (!i.fromHandover || !i.canManage || i.readOnly || i.activations > 0) return null;
  return i.pendingTechnologies > 0 ? "bring_in" : "first_activation";
}
