/** Notification types written by database updates 113 to 116 that carry their own plain-language text. */
export const RECORD_NOTICE_TYPES = [
  "correction_notice", "correction_answer", "correction_outcome", "correction_referred", "correction_reminder", "correction_needs_review",
  "approval_reminder", "approval_overdue", "leave_hr_decision", "pay_authority_needed", "pay_authorised", "pay_finance_check",
  "attendance_gap_to_confirm", "attendance_gap_resolved",
] as const;
