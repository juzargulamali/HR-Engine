/**
 * Safe configuration check for the owner's review (B6): what the SERVER this page runs on is missing before a job may be switched on. Booleans only: no value, no length, no hint of
 * a secret ever leaves this function. It sees the deployment it runs in, so the owner opening the page on Production sees Production's configuration. A scheduled call that is
 * refused for a missing CRON_SECRET, or a run that cannot read data without the service key, is what this line prevents. It does NOT prove the scheduler is registered or has run:
 * that is observed at release (docs/leave-automation-activation.md), and the hosted facts stay Unverified until then.
 */
export interface SetupCheck {
  cronSecret: boolean;
  serviceKey: boolean;
  /** Plain sentences for what is missing; empty when nothing is. */
  needsSetup: string[];
}

export function checkLeaveAutomationSetup(env: Record<string, string | undefined> = process.env): SetupCheck {
  const present = (v: string | undefined) => typeof v === "string" && v.trim().length > 0;
  const cronSecret = present(env.CRON_SECRET);
  const serviceKey = present(env.SUPABASE_SERVICE_ROLE_KEY);
  const needsSetup: string[] = [];
  if (!cronSecret) needsSetup.push("The scheduler's secret (CRON_SECRET) is not set on the server, so scheduled runs would be refused.");
  if (!serviceKey) needsSetup.push("The server's data key (SUPABASE_SERVICE_ROLE_KEY) is not set, so a run could not read or post anything.");
  return { cronSecret, serviceKey, needsSetup };
}
