// HR Batch 1 round 2 (owner answer Q17: "Show the final usable local date and reminders 30, 15 and 7 days ahead").
// An ON-SCREEN reminder only: it is worked out when My Leave is opened, from the credit's own last usable date and the person's own calendar day.
// Nothing is sent and nothing is scheduled: no e-mail, no notification, no job. A credit with no date, on hold or already lapsed gets no reminder.

export const CREDIT_REMINDER_DAYS = [30, 15, 7] as const;
export type CreditReminderStage = (typeof CREDIT_REMINDER_DAYS)[number];
export interface CreditReminder { stage: CreditReminderStage; daysLeft: number; text: string }

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** The reminder for one credit, or null when its last usable date is more than 30 days away, has passed, or is not known. `daysLeft` counts today: 0 means today is the last day. */
export function creditReminder(lot: { final_usable_date: string | null; state: string; days_remaining: number }, today: string): CreditReminder | null {
  if (lot.state !== "usable" || !lot.final_usable_date || !ISO.test(lot.final_usable_date) || !ISO.test(today) || !(Number(lot.days_remaining) > 0)) return null;
  const daysLeft = Math.round((Date.parse(`${lot.final_usable_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (daysLeft < 0 || daysLeft > 30) return null;
  const stage: CreditReminderStage = daysLeft <= 7 ? 7 : daysLeft <= 15 ? 15 : 30;
  const when = daysLeft === 0 ? "Today is the last day to use it" : daysLeft === 1 ? "1 day left to use it (tomorrow is the last day)" : `${daysLeft} days left to use it`;
  return { stage, daysLeft, text: `${when}. Request Recovery Leave for a day on or before the last usable date, or ask HR about an extension.` };
}
