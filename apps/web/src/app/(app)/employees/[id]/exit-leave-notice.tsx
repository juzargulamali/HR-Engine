import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Alert } from "@/components/ui/alert";
import { isExitLeaveView, openExitLeaveRows } from "@/lib/hr/exitLeave";

/**
 * On the Leave tab, above the balance confirmation: why the Annual balance cannot be confirmed yet. Called (not rendered as a component) by
 * LeaveSection. Nothing for people who may not see it, or where there is nothing open.
 */
export async function exitLeaveNotice(employeeId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("exit_leave_view", { p_employee_id: employeeId });
  if (error?.code === "42501") return null;
  if (error || !isExitLeaveView(data)) {
    return <Alert variant="destructive">Could not check for leave booked across or after a last day. This does not mean there is none; reload before confirming a balance.</Alert>;
  }
  const open = openExitLeaveRows(data).length;
  if (open === 0) return null;
  return (
    <Alert variant="warning" data-testid="exit-leave-notice">
      The Annual Leave balance cannot be confirmed yet: {open} booking{open === 1 ? "" : "s"} across or after a last day of employment {open === 1 ? "is" : "are"} not reconciled.{" "}
      <Link href={`/employees/${employeeId}?tab=compensation`} className="font-medium underline underline-offset-2">Open the Compensation tab</Link>
    </Alert>
  );
}
