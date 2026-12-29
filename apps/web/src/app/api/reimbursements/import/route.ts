import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { IMPORT_LIMITS, readImportSheet, unneutralise } from "@/lib/crm/clients-agencies/import/xlsx";

const MAX_ROWS = 200;

/** Reads an uploaded expenses workbook into rows of text. Nothing is stored or written; formulas are never run. */
export async function POST(request: Request) {
  if (!(await getCurrentSession())) return NextResponse.json({ error: "Sign in to import expenses." }, { status: 401 });
  if (Number(request.headers.get("content-length") ?? "0") > IMPORT_LIMITS.maxBytes + 256 * 1024) return NextResponse.json({ error: `The file is larger than ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB.` }, { status: 413 });
  let file: FormDataEntryValue | null;
  try { file = (await request.formData()).get("file"); } catch { return NextResponse.json({ error: "Upload a .xlsx file." }, { status: 400 }); }
  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a .xlsx file." }, { status: 400 });
  const read = await readImportSheet(new Uint8Array(await file.arrayBuffer()), file.name);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
  // The header is the first of the first ten rows that has at least two filled cells.
  const at = read.rows.slice(0, 10).findIndex((r) => (r ?? []).filter(Boolean).length >= 2);
  if (at < 0) return NextResponse.json({ error: "No header row was found in the first sheet." }, { status: 400 });
  const headers = read.rows[at]!.map((h) => unneutralise(h ?? ""));
  const rows = read.rows.slice(at + 1).map((r, i) => ({ source: at + i + 2, cells: (r ?? []).map((c) => unneutralise(c ?? "")) })).filter((r) => r.cells.some(Boolean));
  if (rows.length === 0) return NextResponse.json({ error: "The sheet has headings but no rows." }, { status: 400 });
  if (rows.length > MAX_ROWS) return NextResponse.json({ error: `The sheet has ${rows.length} rows. Import at most ${MAX_ROWS} at a time.` }, { status: 400 });
  return NextResponse.json({ headers, rows, sheet: read.sheetName, fileName: file.name });
}
