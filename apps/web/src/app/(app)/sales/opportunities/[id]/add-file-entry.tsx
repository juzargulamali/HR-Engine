"use client";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { AddFileForms } from "./file-forms";
import { usePickerSlot } from "./file-picker-slot";

/** The one "Add file" entry for a file that belongs to the enquiry but to no checklist row. It shares the page's single picker slot with the rows' "Attach file". */
export function AddFileEntry({ opportunityId }: { opportunityId: string }) {
  const slot = usePickerSlot("general");
  return (
    <div className="space-y-3" data-testid="add-file-entry">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" aria-expanded={slot.open} onClick={slot.toggle}>{slot.open ? "Cancel" : "Add file"}</Button>
        <p className="text-sm text-muted-foreground">Upload a file or add a link. To attach a file to a document on the checklist, use Attach file on its row.</p>
      </div>
      {slot.refused ? <Alert role="status" data-testid="picker-busy">A file is still being added to a checklist row. Wait for it to finish, then add another.</Alert> : null}
      {slot.open ? <AddFileForms opportunityId={opportunityId} onBusyChange={slot.setBusy} /> : null}
    </div>
  );
}
