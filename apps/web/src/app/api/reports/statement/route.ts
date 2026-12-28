import { createElement } from "react";
import { NextResponse } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { createClient } from "@/lib/supabase/server";
import { REPORTS, readQuery } from "@/lib/reports/model";
import { readReport, readReportOptions } from "@/lib/reports/read";
import { reportWorkbook } from "@/lib/reports/excel";
import { ReportDocument } from "@/lib/reports/pdf-document";

export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * The Excel or PDF file of one report. Made on demand, never stored and never given a public link. The database decides whether this person may download this report
 * and for whom, writes the download log, and refuses past the row limit (nothing is cut short).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return fail("Not signed in.", 401);

  const params = Object.fromEntries(new URL(request.url).searchParams);
  const format = params.format === "pdf" ? "pdf" : params.format === "excel" ? "excel" : null;
  if (!format) return fail("Choose Excel or PDF.", 400);
  const query = readQuery(params);
  const opts = await readReportOptions(query.company);
  if ("error" in opts) return fail("Your access could not be checked, so no file was made. Try again.", 503);
  const read = await readReport(query, opts.today, format);
  if ("error" in read) return fail(`${read.error} No file was made.`, 422);
  if (read.data.refused) return fail("You cannot download this report. No file was made.", 403);
  if (read.data.too_large) return fail(`This report has ${read.data.total_rows} rows, more than the ${read.data.limit} a file holds. Choose a shorter period or narrow the filters. No file was made.`, 422);

  const company = query.company && query.company !== "all" ? opts.options.companies.find((c) => c.id === query.company)?.name ?? "Selected company" : opts.options.companies.map((c) => c.name).join(", ");
  const header = { title: REPORTS[query.report], company, period: `${read.period.from} to ${read.period.to}`, generated: opts.today };
  const bytes = format === "excel"
    ? await reportWorkbook(header, read.data)
    : new Uint8Array(await renderToBuffer(createElement(ReportDocument, { header, data: read.data }) as unknown as Parameters<typeof renderToBuffer>[0]));
  return new NextResponse(bytes as BodyInit, {
    headers: {
      "Content-Type": format === "excel" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf",
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${query.report}-${read.period.from}-to-${read.period.to}.${format === "excel" ? "xlsx" : "pdf"}"`,
    },
  });
}
