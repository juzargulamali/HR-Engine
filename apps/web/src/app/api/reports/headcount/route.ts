import { NextResponse } from "next/server";
import { hasRoleAnyScope, isSysAdmin } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { csvDocument, csvText } from "@/lib/csv";

/**
 * A downloadable CSV report. Two checks, the same two the Employees screen applies: the Download CSV button is shown only to an HR Admin
 * (of any company) or a System Administrator, so the file is refused to anyone else; and the rows are read as the signed-in person, so
 * row level security on `employees` scopes them exactly as it scopes the list on screen. No admin client. The file holds no personal
 * e-mail, phone or date of birth, and every cell is neutralised against spreadsheet formulas.
 */
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const session = await getCurrentSession();
  if (!session || session.loadFailed) return NextResponse.json({ error: "Your access could not be checked, so no file was made. Try again." }, { status: 503 });
  if (!hasRoleAnyScope(session.grants, "hr_admin") && !isSysAdmin(session.grants)) return NextResponse.json({ error: "The headcount file is for HR Admin." }, { status: 403 });

  const { data: employees, error } = await supabase
    .from("employees")
    .select("employee_number, first_name, last_name, country_code, job_title, employment_status, employment_type, hire_date, termination_date")
    .is("deleted_at", null)
    .order("last_name");
  if (error) return NextResponse.json({ error: "The employees could not be loaded, so no file was made. Try again." }, { status: 500 });

  const header = [
    "Employee number",
    "First name",
    "Last name",
    "Country",
    "Job title",
    "Employment status",
    "Employment type",
    "Hire date",
    "Termination date",
  ];
  const rows = (employees ?? []).map((e) =>
    [
      e.employee_number,
      e.first_name,
      e.last_name,
      e.country_code,
      e.job_title ?? "",
      e.employment_status,
      e.employment_type,
      e.hire_date,
      e.termination_date ?? "",
    ].map((v) => csvText(v)),
  );
  const csv = csvDocument([header.map((h) => csvText(h)), ...rows]);
  // every file is logged (row 111); a database without it yet still serves the file as before
  const day = new Date().toISOString().slice(0, 10);
  const logged = await supabase.rpc("rpt_log_download" as never, { p_report: "headcount", p_company_id: null, p_from: day, p_to: day, p_format: "csv", p_rows: rows.length } as never);
  if (logged.error && !["42883", "PGRST202"].includes(logged.error.code ?? "")) return NextResponse.json({ error: "The download could not be recorded, so no file was made. Try again." }, { status: 500 });

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="headcount-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
