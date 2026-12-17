import { createClient } from "@/lib/supabase/server";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { AssignAssetForm } from "./assign-asset-form";
import { ReturnAssetControl } from "./return-asset-control";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/workspace/states";
import { Alert } from "@/components/ui/alert";
import { holderState, type HolderRow } from "../../assets/outstanding";

export async function AssetsSection({
  employeeId,
  companyId,
  canManage,
}: {
  employeeId: string;
  companyId: string;
  canManage: boolean;
}) {
  const supabase = await createClient();
  const [{ data: assignments, error: assignmentsError }, { data: availableAssets, error: availableError }] = await Promise.all([
    supabase
      .from("asset_assignments")
      .select("id, asset_id, issued_date, returned_date, condition_on_issue, condition_on_return")
      .eq("employee_id", employeeId)
      .order("issued_date", { ascending: false }),
    canManage
      ? supabase.from("assets").select("id, asset_tag, category").eq("company_id", companyId).eq("status", "in_stock")
      : Promise.resolve({ data: [] as never[], error: null }),
  ]);

  // One extra read (this one person): has the employee left, or are they leaving? Then items still out are the offboarding checklist.
  const openCount = (assignments ?? []).filter((a) => !a.returned_date).length;
  const { data: person, error: personError } =
    openCount > 0
      ? await supabase.from("employees").select("id, first_name, last_name, employment_status, termination_date, deleted_at").eq("id", employeeId).maybeSingle()
      : { data: null, error: null };
  const state = openCount > 0 && !personError && person ? holderState(person as HolderRow, new Date().toISOString().slice(0, 10)) : "active";

  const assetIds = [...new Set((assignments ?? []).map((a) => a.asset_id))];
  const { data: assets, error: assetsError } =
    assetIds.length > 0 ? await supabase.from("assets").select("id, asset_tag, category").in("id", assetIds) : { data: [] as never[], error: null };
  const assetById = new Map((assets ?? []).map((a) => [a.id, a]));

  const here = `/employees/${employeeId}?tab=assets`;
  if (assignmentsError) return <LoadError what="the assigned assets" retryHref={here} />;

  return (
    <div className="space-y-4">
      {openCount > 0 && (state === "left" || state === "leaving") ? (
        <Alert variant="warning" role="status">
          {state === "left" ? "This person has left" : "This person is leaving"}
          {person?.termination_date ? ` (${person.termination_date})` : ""} and still holds {openCount} {openCount === 1 ? "item" : "items"} from the asset register: they must come back.
          {" "}{canManage ? "Next: collect them and record each return below." : "Next: HR Admin collects them and records each return."} Equipment issued through Inventory is listed under the table.
        </Alert>
      ) : null}
      {openCount > 0 && personError ? (
        <LoadError what="whether this person has left" retryHref={here} note="The items below are real; only the leaving check is missing." />
      ) : null}
      {assetsError ? <LoadError what="the asset tags and categories" retryHref={here} note="The assignments below are real; only the asset names could not be read." /> : null}
      <Table stack>
        <TableHeader>
          <TableRow>
            <TableHead>Asset</TableHead>
            <TableHead>Issued</TableHead>
            <TableHead>Returned</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {(assignments ?? []).map((a) => {
            const asset = assetById.get(a.asset_id);
            const isCurrent = !a.returned_date;
            return (
              <TableRow key={a.id}>
                <TableCell>
                  {asset ? (
                    <>
                      <span className="font-mono text-sm">{asset.asset_tag}</span>{" "}
                      <span className="capitalize text-muted-foreground">{asset.category}</span>
                    </>
                  ) : (
                    assetsError ? "Could not load" : "—"
                  )}
                </TableCell>
                <TableCell>{a.issued_date}</TableCell>
                <TableCell>
                  {isCurrent ? <Badge variant="default">Current</Badge> : a.returned_date}
                </TableCell>
                <TableCell>
                  {canManage && isCurrent ? (
                    <ReturnAssetControl assignmentId={a.id} assetId={a.asset_id} employeeId={employeeId} />
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
          {(assignments ?? []).length === 0 ? (
            <TableRow>
              <TableCell colSpan={4}>
                <EmptyState dense title="No assets assigned." />
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>

      {canManage && availableError ? (
        <LoadError what="the in-stock assets available to assign" retryHref={here} />
      ) : canManage ? (
        (availableAssets ?? []).length > 0 ? (
          <AssignAssetForm employeeId={employeeId} availableAssets={availableAssets ?? []} />
        ) : (
          <p className="border-t border-border pt-4 text-sm text-muted-foreground">
            No in-stock assets available to assign — add one from the{" "}
            <a href="/assets" className="text-accent hover:underline">
              Assets
            </a>{" "}
            page first.
          </p>
        )
      ) : null}
    </div>
  );
}
