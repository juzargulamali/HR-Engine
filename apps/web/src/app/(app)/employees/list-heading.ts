import type { EmploymentStatus } from "@/types/database.types";

/** The card title says what the rows ARE: a status filter names that status (Terminated shows former employees), no filter says "Employees" (every status), never "Active" over other statuses. */
const STATUS_HEADING: Record<EmploymentStatus, string> = { active: "Active employees", on_leave: "Employees on leave", suspended: "Suspended employees", terminated: "Terminated employees (former)" };
export const listHeading = (showDeleted: boolean, status: EmploymentStatus | ""): string =>
  showDeleted ? (status ? `${STATUS_HEADING[status]} (including deleted)` : "All employees (including deleted)") : status ? STATUS_HEADING[status] : "Employees";
