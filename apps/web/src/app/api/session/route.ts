import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";

/**
 * "Is this browser still signed in as the person this page was drawn for?" Used by the installed app's resume check (components/pwa/session-guard.tsx) and nothing else.
 * It reuses the ordinary server session (the proxy has already asked the sign-in service about the cookie, and getCurrentSession reads the person's own roles and employee record),
 * so it adds no second session system. Answers, never with cached data:
 *   200 { userId }          signed in (the page compares the id with the one it was drawn for)
 *   503 { state: "unavailable" }  the person's own records could not be read right now: a temporary problem, NOT a sign-out and NOT a refusal
 *   signed out / expired / deactivated: the proxy answers before this runs (a redirect to sign-in), which the page treats as "session ended"
 * Office-display sessions never reach it (the proxy answers 403 for them).
 */
export const dynamic = "force-dynamic";
const HEADERS = { "cache-control": "no-store, private" };

export async function GET() {
  try {
    const session = await getCurrentSession();
    if (!session) return NextResponse.json({ state: "signed_out" }, { status: 401, headers: HEADERS });
    if (session.loadFailed) return NextResponse.json({ state: "unavailable" }, { status: 503, headers: HEADERS });
    return NextResponse.json({ userId: session.userId }, { headers: HEADERS });
  } catch {
    return NextResponse.json({ state: "unavailable" }, { status: 503, headers: HEADERS });
  }
}
