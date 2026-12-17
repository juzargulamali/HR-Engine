"use client";

import { useId, useState } from "react";
import { Modal } from "@/components/sales/modal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export type Done = { error: string | null; notice?: string | null };

/**
 * A button that opens a dialog around a form. The dialog is mounted only while open, so its form state (and any client key made inside it) is new on every open and the same during retries
 * of one open. A notice (what was recorded, or "already there, nothing added twice") stays on screen in a live region until the person closes it.
 */
export function FormDialog({ label, title, description, variant = "outline", size = "sm", children, testId, ariaLabel, dialogSize }: {
  label: string; title: string; description?: string; variant?: "default" | "outline" | "secondary" | "ghost" | "destructive"; size?: "default" | "sm"; testId?: string; ariaLabel?: string; dialogSize?: "default" | "wide" | "xl";
  children: (done: (s: Done) => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const close = () => { setOpen(false); setNotice(null); };
  return (
    <>
      <Button type="button" variant={variant} size={size} className="min-h-11 sm:min-h-0" onClick={() => setOpen(true)} data-testid={testId} aria-label={ariaLabel}>{label}</Button>
      <Modal open={open} onClose={close} title={title} description={description} size={dialogSize}>
        {notice ? (
          <div className="space-y-3">
            <Alert role="status">{notice}</Alert>
            <Button type="button" className="min-h-11 sm:min-h-0" onClick={close}>Close</Button>
          </div>
        ) : children((s) => { if (s.notice) setNotice(s.notice); else close(); })}
      </Modal>
    </>
  );
}

/** One client key per mounted form (so per dialog open): a double submit or a retry is one record. */
export function ClientKey() {
  const [key] = useState(() => crypto.randomUUID());
  const id = useId();
  return <input type="hidden" name="clientKey" value={key} data-testid="client-key" id={id} />;
}
