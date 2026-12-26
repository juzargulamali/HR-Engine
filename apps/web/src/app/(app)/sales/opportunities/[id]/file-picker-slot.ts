import { useCallback, useEffect, useState } from "react";

/**
 * One active file picker on the enquiry page. The "Add file" entry and every checklist row's "Attach file" share this slot: opening one closes the other, except while a file is in
 * flight (uploading, being recorded or waiting for the person's choice), when the new request is refused so the destination never changes under a file. Pure client state: no request is made.
 */
type Holder = { id: string; busy: boolean; close: () => void };
let holder: Holder | null = null;

export function requestPicker(id: string, close: () => void): boolean {
  if (holder && holder.id !== id) { if (holder.busy) return false; holder.close(); }
  holder = { id, busy: false, close };
  return true;
}
export function releasePicker(id: string) { if (holder?.id === id) holder = null; }
export function markPickerBusy(id: string, busy: boolean) { if (holder?.id === id) holder.busy = busy; }
export function isPickerBusy(id?: string) { return !!holder && holder.busy && (!id || holder.id === id); }
export function pickerHolder() { return holder?.id ?? null; }

/** `open` is this picker's state; `toggle()` opens (asking the slot) or closes it; `setBusy` is passed to the upload. `refused` is set when another picker holds a file in flight. */
export function usePickerSlot(id: string) {
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const close = useCallback(() => { setOpen(false); releasePicker(id); }, [id]);
  const toggle = useCallback(() => {
    setRefused(false);
    if (open) { if (isPickerBusy(id)) return; close(); return; }
    if (requestPicker(id, close)) setOpen(true); else setRefused(true);
  }, [open, id, close]);
  const setBusy = useCallback((b: boolean) => { markPickerBusy(id, b); }, [id]);
  useEffect(() => () => releasePicker(id), [id]);
  return { open, toggle, close, setBusy, refused };
}
