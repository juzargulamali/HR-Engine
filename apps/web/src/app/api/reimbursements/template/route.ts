import ExcelJS from "exceljs";
import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { FIELDS } from "@/lib/expenses/import";

/** The blank expenses workbook, generated on request (nothing is stored). */
export async function GET() {
  if (!(await getCurrentSession())) return NextResponse.json({ error: "Sign in to download the template." }, { status: 401 });
  const wb = new ExcelJS.Workbook();
  wb.creator = "ENGINIOUS OS";
  const ws = wb.addWorksheet("Expenses");
  ws.addRow(FIELDS.map(([, label]) => label.replace(/ \(.*/, "")));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  FIELDS.forEach((_, i) => { ws.getColumn(i + 1).width = 22; });
  ws.getColumn(1).numFmt = "yyyy-mm-dd";
  const help = wb.addWorksheet("Instructions");
  ["One row per receipt or invoice.", "Date: yyyy-mm-dd or a normal date cell. Amount: numbers only. Currency: 3 letters.", "Job: the job code or name, or Internal. Leave blank to use the value you choose for the whole batch.",
    "Paid by: blank for your own money, or Company card, Company bill, Advance.", "Person: leave blank for yourself.", "Receipt file name: the name of the file you attach for that row.", "Formulas are never run; only the values stored in the cells are read."]
    .forEach((l) => help.addRow([l]));
  help.getColumn(1).width = 110;
  const bytes = await wb.xlsx.writeBuffer();
  return new NextResponse(Buffer.from(bytes), {
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="expenses-template.xlsx"', "cache-control": "no-store" },
  });
}
