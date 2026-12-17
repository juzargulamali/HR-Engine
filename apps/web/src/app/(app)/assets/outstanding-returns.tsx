import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OutstandingGroup } from "./outstanding";

const STATE_LABEL = { left: "Has left", leaving: "Leaving", unknown: "Status not readable", active: "Current employee" } as const;

/**
 * Items that are out with someone, grouped by person, leavers first. Reads nothing itself. The next action is always the same and is named:
 * HR Admin records the return on the person's Assets tab (Finance only reads this list).
 */
export function OutstandingReturns({ groups, canAct }: { groups: OutstandingGroup[]; canAct: boolean }) {
  const leavers = groups.filter((g) => g.state === "left" || g.state === "leaving");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Outstanding returns</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Items from this register that are still out with someone. {canAct ? "Open the person to record the return." : "HR Admin records each return."}{" "}
          Equipment the warehouse issued through Inventory is listed in{" "}
          <Link href="/inventory/stock?view=people" className="font-medium text-foreground underline underline-offset-2">Inventory, with people</Link>.
        </p>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing from this register is out with anyone.</p>
        ) : (
          <>
            {leavers.length > 0 ? (
              <p role="status" className="text-sm font-medium text-[hsl(var(--os-amber))]">
                {leavers.length} {leavers.length === 1 ? "person has" : "people have"} left or {leavers.length === 1 ? "is" : "are"} leaving while still holding company items.
              </p>
            ) : null}
            <ul className="divide-y divide-border rounded-md border border-border">
              {groups.map((g) => (
                <li key={g.employeeId} className="space-y-1 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/employees/${g.employeeId}?tab=assets`} className="font-medium underline underline-offset-2">{g.name}</Link>
                    <Badge variant={g.state === "left" ? "destructive" : g.state === "leaving" ? "secondary" : "outline"}>
                      {STATE_LABEL[g.state]}{g.terminationDate && g.state !== "active" ? ` (${g.terminationDate})` : ""}
                    </Badge>
                  </div>
                  <p className="min-w-0 break-words text-sm text-muted-foreground">
                    {g.items.map((i) => `${i.tag || "Unnamed item"}${i.category ? ` (${i.category})` : ""}${i.issuedDate ? `, since ${i.issuedDate}` : ""}`).join("; ")}
                  </p>
                  <p className="text-sm">Next: HR Admin {g.state === "left" || g.state === "leaving" ? "collects the items and records the return" : "records the return"}.</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
