import Image from "next/image";
import Link from "next/link";
import { REPORTS, queryString, readQuery } from "@/lib/reports/model";
import { readReport, readReportOptions } from "@/lib/reports/read";
import { Alert } from "@/components/ui/alert";
import { LoadError } from "@/components/workspace/states";
import { ReportTable } from "../report-table";
import { PrintButton } from "./print-button";

export const metadata = { title: "Print report" };

/** The printable copy of a report. Opening it is a download as far as access and the log go: the database decides and records it. */
export default async function PrintReportPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const query = readQuery(await searchParams);
  const back = `/reports?${queryString(query)}`;
  const opts = await readReportOptions(query.company);
  if ("error" in opts) return <LoadError what="the report" retryHref={back} />;
  const read = await readReport(query, opts.today, "print");
  if ("error" in read) return <Alert variant="destructive" role="alert">{read.error}</Alert>;
  if (read.data.refused) return <Alert variant="destructive" role="alert">You cannot print this report.</Alert>;
  if (read.data.too_large) return <Alert variant="warning">This report has {read.data.total_rows} rows, more than can be printed at once. Choose a shorter period or narrow the filters.</Alert>;
  const company = query.company && query.company !== "all" ? opts.options.companies.find((c) => c.id === query.company)?.name : opts.options.companies.map((c) => c.name).join(", ");
  return (
    <div className="space-y-4" data-testid="print-report">
      <div className="flex gap-3 print:hidden"><PrintButton /><Link className="self-center text-accent underline" href={back}>Back to the report</Link></div>
      <header>
        <Image src="/brand/enginious-logo.png" alt="Enginious" width={150} height={40} className="h-auto w-[150px]" />
        <h1 className="text-xl font-semibold">{REPORTS[query.report]}</h1>
        <p className="text-sm">{company}</p>
        <p className="text-sm">Period: {read.period.from} to {read.period.to}. Generated: {opts.today}.</p>
      </header>
      {read.data.total_rows === 0 ? <p>No records for this period and these filters.</p> : <ReportTable data={read.data} />}
      {/* page numbers come from the browser's own print header and footer, and from this rule where it is supported */}
      <style>{`@media print { @page { size: landscape; @bottom-right { content: "Page " counter(page) " of " counter(pages); } } .os-shell-surface, .os-signature aside, nav, aside { display: none !important; } }`}</style>
    </div>
  );
}
