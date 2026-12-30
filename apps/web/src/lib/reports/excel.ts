import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { currencyDecimals } from "../expenses/money";
import { cellText, totalLabel, type ReportData } from "./model";

export interface FileHeader { title: string; company: string; period: string; generated: string }

/** The same rows and totals the screen shows. Text stays text (ExcelJS never evaluates a string as a formula); figures are numbers; an unknown is words. */
export async function reportWorkbook(header: FileHeader, data: ReportData): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Report", { pageSetup: { orientation: "landscape", fitToPage: true, fitToHeight: 0 } });
  sheet.headerFooter.oddFooter = `&L${header.title}&RPage &P of &N`;
  const logo = book.addImage({ base64: readFileSync(path.join(process.cwd(), "public", "brand", "enginious-logo.png")).toString("base64"), extension: "png" });
  sheet.addImage(logo, { tl: { col: 0, row: 0 }, ext: { width: 150, height: 40 } });
  sheet.addRow([]); sheet.addRow([]); sheet.addRow([]);
  for (const line of [header.title, header.company, `Period: ${header.period}`, `Generated: ${header.generated}`]) sheet.addRow([line]).font = { bold: true };
  sheet.addRow([]);
  const head = sheet.addRow(data.columns.map((c) => c.label));
  head.font = { bold: true };
  sheet.pageSetup.printTitlesRow = `${head.number}:${head.number}`;
  /** A currency with other than two decimals gets its own number format on that row's money cells. */
  const formatRow = (added: { getCell: (n: number) => { numFmt: string } }, currency: string | null | undefined) => {
    const d = currencyDecimals(currency);
    if (d !== 2) data.columns.forEach((c, i) => { if (c.type === "money") added.getCell(i + 1).numFmt = d === 0 ? "#,##0" : "#,##0.000"; });
  };
  for (const row of data.rows) {
    const added = sheet.addRow(data.columns.map((c) => {
      const v = row[c.key];
      const numeric = c.type === "money" || c.type === "number" || c.type === "days";
      return numeric && v !== null && v !== undefined && v !== "" ? Number(v) : cellText(c, v as string | null);
    }));
    formatRow(added, row.currency as string | null);
  }
  if (data.rows.length === 0) sheet.addRow(["No records for this period and these filters."]);
  if (data.totals.length > 0) {
    sheet.addRow([]);
    sheet.addRow(["Totals"]).font = { bold: true };
    for (const t of data.totals) {
      const row = sheet.addRow(data.columns.map((c) => (c.sum && t.values[c.key] !== null && t.values[c.key] !== undefined ? Number(t.values[c.key]) : "")));
      row.getCell(1).value = totalLabel(t);
      row.font = { bold: true };
      formatRow(row, t.currency);
    }
  }
  data.columns.forEach((c, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = c.type === "text" ? 22 : 14;
    if (c.type === "money") column.eachCell((cell) => { cell.numFmt ||= "#,##0.00"; });
  });
  return new Uint8Array(await book.xlsx.writeBuffer());
}
