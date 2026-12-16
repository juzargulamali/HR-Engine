import { NextResponse } from "next/server";

/**
 * Public, read-only statement of what THIS build can do, so the owner's gate check (os-shell-checks/privbd-gate-check.mjs) can tell a build that is compatible with the protected employee
 * private fields from an older one (an older build has no such route: 404). It carries no data and no secret: two capability flags and the commit the host reports for the build.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    { privateFieldReader: true, birthDateCompareAndSet: true, commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null },
    { headers: { "cache-control": "no-store" } },
  );
}
