"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { PROBATION_CHOICES } from "@/lib/hr/lifecycle";

/**
 * Notice and probation of a contract. Nothing is assumed: a blank notice is kept as "not confirmed", and a probation nobody recorded stays
 * "not recorded". The database works out the probation end date from the start date and the months chosen.
 */
export function ContractTermFields({ renewal = false }: { renewal?: boolean }) {
  const [probation, setProbation] = useState("");
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="noticePeriodDays">Notice period in the contract (days)</Label>
        <Input id="noticePeriodDays" name="noticePeriodDays" type="number" min={0} className="h-11" />
        <p className="text-sm text-muted-foreground">Enter the agreed number. Blank means not confirmed yet.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="probationChoice">Probation</Label>
        <Select id="probationChoice" name="probationChoice" value={probation} onChange={(e) => setProbation(e.target.value)} className="h-11">
          {PROBATION_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
        <p className="text-sm text-muted-foreground">{renewal ? "Leave \"Not recorded yet\" to keep the current probation. A renewal does not restart it." : "A rehired person has no new probation."}</p>
      </div>
      {probation === "custom" ? (
        <div className="space-y-1.5">
          <Label htmlFor="probationEndDate">Probation end date</Label>
          <Input id="probationEndDate" name="probationEndDate" type="date" required className="h-11" />
        </div>
      ) : null}
    </>
  );
}
