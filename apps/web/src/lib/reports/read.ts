import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import { notInstalled } from "@/lib/hr/lifecycle";
import { filtersOf, periodFor, type ReportData, type ReportOptions, type ReportQuery } from "./model";

export type OptionsResult = { options: ReportOptions; today: string } | { error: "not_installed" | "failed" };

/** The reports this person has and the choices they may filter by, with "today" on the chosen (or own) company's calendar. */
export async function readReportOptions(company?: string): Promise<OptionsResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("rpt_options" as never);
  if (error) return { error: notInstalled(error) ? "not_installed" : "failed" };
  const options = data as unknown as ReportOptions;
  const id = company && company !== "all" ? company : options.own_company ?? options.companies[0]?.id;
  let country: string | null = null;
  if (id) {
    const read = await supabase.from("companies").select("country_code").eq("id", id).maybeSingle();
    if (read.error) return { error: "failed" };
    country = (read.data as { country_code: string | null } | null)?.country_code ?? null;
  }
  return { options, today: getBusinessDateString(resolveCountryTimeZone(country ?? "AE")) };
}

export async function readReport(q: ReportQuery, today: string, use: "screen" | "excel" | "pdf" | "print", page = 1, pageSize = 50): Promise<{ data: ReportData; period: { from: string; to: string } } | { error: string }> {
  const period = periodFor(q.preset, today, q.from, q.to);
  if (!period) return { error: "Choose both dates, the first not after the last." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("rpt_report" as never, { p_report: q.report, p_from: period.from, p_to: period.to, p_filters: filtersOf(q), p_for: use, p_limit: pageSize, p_offset: (page - 1) * pageSize } as never);
  if (error) return { error: error.code === "22023" || error.code === "42501" ? error.message : "Could not load the report. Try again." };
  return { data: data as unknown as ReportData, period };
}
