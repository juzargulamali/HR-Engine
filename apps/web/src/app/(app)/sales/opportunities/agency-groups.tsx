import Link from "next/link";
import { crmStageLabel } from "@enginious-hr/domain";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { groupByAgency } from "@/lib/crm/enquiry-list";
import type { EnquiryListItem } from "@/lib/crm/enquiry-list-data";

/**
 * "By agency": the enquiries the list already returned (same row visibility, search and filters), grouped by the agency they came through, with a "Direct client" group for those that have none. It adds no read:
 * the groups cover the rows of THIS page, and the line above says so when more match than are shown. The agency is a separate, searchable field of the enquiry; it is never part of a folder name.
 */
export function AgencyGroups({ rows, matched }: { rows: EnquiryListItem[]; matched: number }) {
  const groups = groupByAgency(rows);
  return (
    <div className="space-y-6" data-testid="agency-groups">
      {matched > rows.length ? <p className="text-sm text-muted-foreground" role="status">Showing {rows.length} of {matched} enquiries, grouped by agency. Each group covers the rows on this page only; narrow the list or use the page links to see the rest.</p> : null}
      {groups.map((g) => (
        <section key={g.key} aria-labelledby={`agency-${g.key}`} data-testid={g.direct ? "agency-group-direct" : "agency-group"}>
          <h2 id={`agency-${g.key}`} className="mb-2 text-base font-semibold">{g.label} <span className="font-normal text-muted-foreground">({g.items.length})</span></h2>
          <Table>
            <TableHeader><TableRow><TableHead>Enquiry</TableHead><TableHead>Client</TableHead><TableHead>Stage</TableHead><TableHead>Owner</TableHead></TableRow></TableHeader>
            <TableBody>
              {g.items.map((i) => (
                <TableRow key={i.opp.id}>
                  <TableCell><Link href={`/sales/opportunities/${i.opp.id}`} className="font-medium underline-offset-2 hover:underline">{i.opp.reference}</Link> <span className="text-muted-foreground">{i.opp.title}</span></TableCell>
                  <TableCell>{i.client?.name ?? "No client recorded"}</TableCell>
                  <TableCell>{crmStageLabel(i.opp.stage)}</TableCell>
                  <TableCell>{i.ownerName}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
    </div>
  );
}
