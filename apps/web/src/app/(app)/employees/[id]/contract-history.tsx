"use client";

import { startTransition, useActionState, useState } from "react";
import { addContractVersion } from "@/lib/actions/employees";
import type { ActionState } from "@/lib/actions/companies";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ContractTermFields } from "@/components/hr/contract-term-fields";
import { probationText } from "@/lib/hr/lifecycle";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";

const initialState: ActionState = { error: null };

interface ContractRow {
  id: string;
  contract_type: string;
  start_date: string;
  end_date: string | null;
  notice_period_days: number;
  notice_confirmed?: boolean;
  probation_choice?: string | null;
  probation_end_date?: string | null;
  is_current: boolean;
  version_no: number;
}

export function ContractHistory({
  employeeId,
  contracts,
  currentAsOfTodayVersionNo,
  canEdit,
  startOpen = false,
  employeeName,
  companyName,
  hireDate,
}: {
  employeeId: string;
  contracts: ContractRow[];
  currentAsOfTodayVersionNo: number | null;
  canEdit: boolean;
  /** Open the add-contract form already expanded (the setup step "Add contract" links here), with the employee and company shown. */
  startOpen?: boolean;
  employeeName?: string;
  companyName?: string;
  /** The first contract's start date is offered as the hire date, so it is not retyped. */
  hireDate?: string;
}) {
  const [state, formAction, pending] = useActionState(addContractVersion, initialState);
  const [type, setType] = useState("permanent");
  const currentRow = contracts.find((c) => c.is_current);
  const nextVersionNo = (contracts[0]?.version_no ?? 0) + 1;

  return (
    <div className="space-y-4">
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Start</TableHead>
            <TableHead>End</TableHead>
            <TableHead>Notice</TableHead>
            <TableHead>Probation</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {contracts.map((c) => (
            <TableRow key={c.id}>
              <TableCell>{c.version_no}</TableCell>
              <TableCell className="capitalize">{c.contract_type.replace("_", " ")}</TableCell>
              <TableCell>{c.start_date}</TableCell>
              <TableCell>{c.end_date ?? "—"}</TableCell>
              <TableCell>{c.notice_period_days}d{c.notice_confirmed === false ? " (not confirmed)" : ""}</TableCell>
              <TableCell>{probationText(c.probation_choice, c.probation_end_date, (iso) => iso)}</TableCell>
              <TableCell className="space-x-1">
                {c.is_current ? <Badge>current</Badge> : null}
                {c.version_no === currentAsOfTodayVersionNo ? (
                  <Badge variant="outline">in effect today</Badge>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
          {contracts.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7}>
                <EmptyState dense title="No contract on record yet." />
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>

      {canEdit ? (
        <details open={startOpen} className="border-t border-border pt-4" data-testid="add-contract">
          <summary className="cursor-pointer text-sm font-medium">{currentRow ? "Add a new contract version" : "Add the first contract"}</summary>
        {/* submitted by hand so that a refusal keeps what was typed */}
        <form onSubmit={(e) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => formAction(data)); }} className="mt-3 space-y-3">
          {employeeName ? <div className="rounded-md bg-muted/50 px-3 py-2 text-sm" data-testid="add-contract-who"><span className="font-medium">{employeeName}</span>{companyName ? ` · ${companyName}` : ""}</div> : null}
          <input type="hidden" name="employeeId" value={employeeId} />
          <input type="hidden" name="currentContractId" value={currentRow?.id ?? ""} />
          <input type="hidden" name="nextVersionNo" value={nextVersionNo} />
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="contractType">Type</Label>
              <Select id="contractType" name="contractType" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="probation">Probation</option>
                <option value="permanent">Permanent</option>
                <option value="fixed_term">Fixed term</option>
                <option value="contractor">Contractor</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="startDate">Start date</Label>
              <Input id="startDate" name="startDate" type="date" required defaultValue={!currentRow ? hireDate : undefined} />
            </div>
            {type === "fixed_term" || type === "probation" || type === "contractor" ? (
              <div className="space-y-1.5">
                <Label htmlFor="endDate">End date{type === "fixed_term" ? "" : " (if it has one)"}</Label>
                <Input id="endDate" name="endDate" type="date" required={type === "fixed_term"} />
              </div>
            ) : null}
            <ContractTermFields renewal={!!currentRow} />
            <div className="space-y-1.5">
              <Label htmlFor="fteFraction">FTE fraction</Label>
              <Input id="fteFraction" name="fteFraction" type="number" defaultValue={1} step="0.05" min="0.05" max="1" />
              <p className="text-sm text-muted-foreground">1.0 = full-time. Prorates Poland Annual Leave for part-time contracts.</p>
            </div>
          </div>
          {state.error ? <Alert variant="destructive">{state.error}</Alert> : null}
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Saving…" : currentRow ? "Supersede with new version" : "Add contract"}
          </Button>
          <p className="text-sm text-muted-foreground">
            {currentRow ? `This becomes the current version; version ${currentRow.version_no} stays on record for history.` : "This becomes contract version 1 for this employee."}
          </p>
        </form>
        </details>
      ) : null}
    </div>
  );
}
