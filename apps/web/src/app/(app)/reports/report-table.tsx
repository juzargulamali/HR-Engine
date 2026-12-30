import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { cellText, totalLabel, type ReportData } from "@/lib/reports/model";

export function ReportTable({ data }: { data: ReportData }) {
  const sums = data.columns.filter((c) => c.sum);
  return (
    <div className="space-y-4">
      <Table stack>
        <TableHeader>
          <TableRow>{data.columns.map((c) => <TableHead key={c.key}>{c.label}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.map((row, i) => (
            <TableRow key={i} data-testid="report-row">
              {data.columns.map((c, n) => (
                <TableCell key={c.key} data-label={c.label} className="break-words">
                  {cellText(c, row[c.key] as string | number | null, row.currency as string | null)}
                  {n === 0 && row._pending ? <Badge variant="outline" className="ml-2">Not yet approved</Badge> : null}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.totals.length > 0 && sums.length > 0 ? (
        <section data-testid="report-totals" className="space-y-2 text-sm">
          <h2 className="font-medium">Totals for all {data.total_rows} rows</h2>
          {data.totals.map((t, i) => (
            <p key={i}>
              <span className="font-medium">{totalLabel(t)}: </span>
              {sums.filter((c) => t.values[c.key] !== null && t.values[c.key] !== undefined).map((c) => `${c.label} ${cellText(c, t.values[c.key]!, t.currency)}`).join("; ")}
            </p>
          ))}
        </section>
      ) : null}
    </div>
  );
}
