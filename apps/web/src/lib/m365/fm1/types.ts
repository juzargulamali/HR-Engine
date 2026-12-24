// Public types of the FM1 job-folder lifecycle. Types and constants only (safe to import from client components with `import type`).
export type TransitionKind = "to_in_progress" | "to_completed" | "return_to_in_progress" | "return_to_enquiries";
export type Confirmation = { activeEditing: boolean; linkedMedia: boolean; accessBoundary: boolean; documents: boolean; note?: string };
export type ConfirmationKey = keyof Omit<Confirmation, "note">;
export type FolderGuidanceCode = "off" | "config" | "unreadable" | "missing" | "forbidden" | "renamed" | "displaced" | "ambiguous" | "moving" | "needs_review" | "boundary" | "no_destination" | "pending_work" | "not_allowed" | "busy" | "retry" | "reconfirm";
export type Fm1Result = { ok: boolean; message: string; code?: FolderGuidanceCode };
export type Risk = { code: string; text: string };

export type JobFolderView =
  | { mode: "off" | "legacy" | "failed"; message?: string }
  /** Listed for FM1 (for example after it was saved) and no job folder and no workspace yet: the one reachable action is Prepare job folder. */
  | { mode: "unprepared"; canPrepare: boolean }
  | {
      mode: "container"; state: "pending" | "ready" | "moving" | "needs_review"; location: "enquiries" | "in_progress" | "completed"; path: string;
      canOpenDirect: boolean; directBlockedReason?: string; winConfirmed: boolean; destination?: { label: string; kind: TransitionKind };
      risks: Risk[]; openTransition?: { id: string; kind: TransitionKind; state: string; attempts: number; guidance: string; confirmed: boolean };
      retry?: { due: boolean; at: string | null }; canPrepare: boolean; canPlan: boolean; canConfirm: boolean; guidance?: string; containerId: string;
    };
export type MovePlan = { transitionId: string; kind: TransitionKind; fromPath: string; toPath: string; risks: Risk[]; requires: ConfirmationKey[]; state: string };
export type MovePlanResult = Fm1Result & { plan?: MovePlan };
export type MoveRunResult = Fm1Result & { state?: "moved" | "retry_later" | "needs_review" | "refused"; transitionId?: string; attempts?: number };
export type ActivationFoldersResult = Fm1Result & { created?: string[]; kept?: string[]; flagged?: { name: string; reason: string }[] };

/** One distinct sentence per cause (the person must never get one generic "folder problem"). No folder is changed by any of them. */
export const GUIDANCE: Record<"unavailable" | "pending" | "missing" | "forbidden" | "unreadable" | "renamed" | "displaced" | "ambiguous" | "moving" | "needs_review" | "boundary" | "config" | "off", string> = {
  pending: "Saved. The Microsoft folder is not ready yet. Try again in a moment; your enquiry is not affected.",
  missing: "The job folder could not be found in Microsoft (it was deleted or moved out of reach). Nothing was changed. A manager asks the owner to restore it, then reviews it here.",
  forbidden: "Microsoft refused access to the job folder. Nothing was changed. A manager asks the owner to check the app's access.",
  unreadable: "The job folder could not be read just now (a temporary problem). Nothing was changed. Try again.",
  renamed: "The job folder was renamed outside the OS. Nothing was changed. A manager reviews it and confirms the new name here.",
  displaced: "The job folder is not where the OS put it (it was moved outside the OS). Nothing was changed. A manager reviews it and confirms its place here.",
  ambiguous: "More than one folder in Microsoft could be this job's folder. Nothing was created or changed. A manager chooses which one is right with the owner.",
  moving: "The job folder is being moved. File actions for this job pause until the move is checked. Nothing is lost.",
  needs_review: "The job folder needs a manager's review before files can be added or opened. Nothing was changed.",
  boundary: "Direct folder access has not been confirmed for this site. Use the files listed here instead.",
  unavailable: "Whether this record uses a job folder could not be confirmed just now. Nothing was created or changed. Try again.",
  config: "The Microsoft setup does not match what the owner approved. Nothing was contacted or changed.",
  off: "Microsoft folder management is not switched on here.",
};
export const SQLSTATE_UNDEFINED_FUNCTION = "42883";
