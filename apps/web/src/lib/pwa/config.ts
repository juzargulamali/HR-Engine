/**
 * Enginious OS installable app (PWA): the single place for its constants. No tenant, user or token data ever goes here: the manifest is public (it is fetched before sign-in).
 * Every address is RELATIVE to the site's own origin, so a change of domain needs no change here (the owner re-installs test copies after the cutover).
 */
export const PWA_NAME = "Enginious OS";
export const PWA_SHORT_NAME = "Enginious OS";
export const PWA_DESCRIPTION = "Enginious OS: people, attendance, leave, projects and sales for Enginious staff.";
/** The deep navy of the launcher icon and the dark theme chrome (hsl(198 26% 10%) = #131c20 is the app's own dark page colour). */
export const PWA_THEME_COLOR = "#0b1624";
export const PWA_BACKGROUND_COLOR = "#0b1624";

/**
 * Launcher shortcuts. Each is an EXISTING screen (nothing is invented) and each only OPENS it: no shortcut clocks, approves or starts the camera. The normal session, role,
 * company and office-board (/tv) checks run on arrival exactly as for any link: signed out goes to sign-in and comes back; a person without access to a screen gets that
 * screen's own "no access" answer (an office-board identity is sent back to the board by the sign-in layer).
 *   Clock In / Out -> /attendance-clock (the clock screen: it shows the state, the person presses the button)
 *   My Work        -> /projects/work    (the person's own task list)
 *   Approvals      -> /approvals        (the person's own decisions waiting)
 *   Scan QR        -> /inventory/scan   (the scan screen: the camera starts only when the person presses Start)
 */
export const PWA_SHORTCUTS = [
  { name: "Clock In / Out", short_name: "Clock", url: "/attendance-clock" },
  { name: "My Work", short_name: "My Work", url: "/projects/work" },
  { name: "Approvals", short_name: "Approvals", url: "/approvals" },
  { name: "Scan QR", short_name: "Scan QR", url: "/inventory/scan" },
] as const;

/**
 * The address a staff phone-installation QR may point to. It is NEVER taken from the request, the current page or a Preview host: only from an explicit setting the owner
 * adds when the permanent address is approved. Until then this returns null and the QR is not offered. Accepts only a plain https origin (no credentials, path, query or fragment).
 */
export function approvedStaffInstallUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== "/") return null;
  return u.origin + "/";
}
