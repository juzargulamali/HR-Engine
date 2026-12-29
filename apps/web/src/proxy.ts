import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { configurationErrorPage, missingSettings } from "@/lib/config-check";
import { displayMayReach, isDisplayUser, TV_PATH } from "@/lib/operations-tv/gate";

// /set-password and /reset-password must stay public: they're where an
// invite/recovery email lands before the recipient has any session cookie
// at all — the token arrives as a URL hash fragment, which never reaches
// this server-side check, only the browser JS running on that page (see
// components/auth/password-reset-form.tsx). /forgot-password is the request
// form that sends that email in the first place, so it's public for the
// same reason /login is.
//
// /api/cron/crm-reminders and /api/cron/employment-changes are called by the scheduler with no session cookie, so the sign-in redirect would swallow them.
// Each authenticates itself with CRON_SECRET (lib/cron/auth.ts) and returns 401 without it. /api/cron/leave-accrual and /api/cron/comp-day-expiry are listed so that the
// scheduler's session-less call (registered in apps/web/vercel.json) reaches the route; the database switches stay OFF until the owner enables each job in the app.
// Listing a path only lets the request past the sign-in redirect: the route still refuses without the secret, and a second database switch keeps posting off. The other older /api/cron/* routes are
// deliberately left exactly as they were.
// /api/cron/record-reminders is listed for the same reason; it refuses without CRON_SECRET, does nothing unless HR_REMINDERS_ENABLED is "true", and is on no schedule.
// /api/test/m365-cloud is listed so the local browser proof can reach it without a session; the route itself answers 404 unless the local test adapter flag is set, VERCEL is unset and the x-local-test header matches CRON_SECRET.
// /api/release-capability is a public, read-only statement of the build's capabilities (no data): the Stage C gate check asks every listed deployment for it.
const PUBLIC_PATHS = ["/login", "/set-password", "/forgot-password", "/reset-password", "/api/cron/crm-reminders", "/api/cron/employment-changes", "/api/cron/leave-accrual", "/api/cron/comp-day-expiry", "/api/cron/record-reminders", "/api/release-capability", "/api/test/m365-cloud"];

export async function proxy(request: NextRequest) {
  // An environment without the Supabase settings (for example a Preview whose variables are not enabled) cannot authenticate
  // anyone. Say so, naming the settings (never their values), instead of crashing every request with a bare 500. This denies
  // access exactly as the crash did; it does not skip the sign-in check.
  const missing = missingSettings({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  if (missing.length > 0) {
    console.error(`[config] ${request.nextUrl.pathname}: refusing to serve because these settings are missing in this environment: ${missing.join(", ")}`);
    return new NextResponse(configurationErrorPage(missing), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          for (const { name, value, options } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Required even though we don't use the value directly — this call is
  // what actually refreshes an expiring session and rewrites the cookie.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isPublicPath = PUBLIC_PATHS.some((path) => request.nextUrl.pathname.startsWith(path));

  if (!user && !isPublicPath) {
    const loginUrl = new URL("/login", request.url);
    // The query string comes back too: a scanned label (/inventory/scan?c=CODE) opens its record after sign-in.
    loginUrl.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }

  // An office-board display identity (app_metadata.ops_tv) reaches only the board, its refresh route and sign-in. Anything else goes back to the board;
  // the API answers 403 rather than redirecting. The database refuses such an account on its own as well (no employee record, no grant).
  if (user && isDisplayUser(user)) {
    const path = request.nextUrl.pathname;
    if (path.startsWith("/api/") && !displayMayReach(path)) return new NextResponse(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json", "cache-control": "no-store, private" } });
    if (path === "/login" || !displayMayReach(path)) return NextResponse.redirect(new URL(TV_PATH, request.url));
  }

  if (user && request.nextUrl.pathname === "/login") {
    return NextResponse.redirect(new URL("/", request.url));
  }

  return response;
}

export const config = {
  // `os-preview` is the design-only ENGINIOUS OS preview: static sample data, no session, no database.
  // It is hidden in Production by its own layout gate (app/os-preview/_lib/gate.ts).
  // `manifest.webmanifest` (the installable app's manifest, static, no data) must load before sign-in, so a browser can read it on the sign-in page: exactly that one file is excluded. The launcher icons
  // (/pwa/*.png and the apple icon) are already covered by the image-extension exclusion. No worker file exists, so none is excluded.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest\\.webmanifest$|os-preview(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
