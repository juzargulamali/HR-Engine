// The Microsoft file integration is OFF unless explicitly switched on, in every environment including Preview. Reading the configuration never touches the network.
export type M365Config =
  | { enabled: false; reason: string }
  | { enabled: true; tenantId: string; siteId: string; driveId: string; clientId: string; maxProtectedCopyBytes: number };

export const DEFAULT_PROTECTED_COPY_BYTES = 50 * 1024 * 1024;   // the pilot verifies small exports only; big media stays in Microsoft and is never relayed

export function readM365Config(env: Record<string, string | undefined>): M365Config {
  if (env.M365_FILES_ENABLED !== "1") return { enabled: false, reason: "The Microsoft file integration is switched off." };
  // Preview and every non-production environment needs its own explicit second switch, so a copied production setting never turns a Preview on by accident.
  if (env.VERCEL_ENV && env.VERCEL_ENV !== "production" && env.M365_FILES_ENABLED_NONPROD !== "1") return { enabled: false, reason: "The Microsoft file integration is off outside production." };
  const need = ["M365_TENANT_ID", "M365_SITE_ID", "M365_DRIVE_ID", "M365_CLIENT_ID"] as const;
  const missing = need.filter((k) => !env[k]);
  if (missing.length) return { enabled: false, reason: `The Microsoft file integration is not fully configured (missing ${missing.join(", ")}).` };
  const cap = Number(env.M365_MAX_PROTECTED_COPY_BYTES);
  return { enabled: true, tenantId: env.M365_TENANT_ID!, siteId: env.M365_SITE_ID!, driveId: env.M365_DRIVE_ID!, clientId: env.M365_CLIENT_ID!,
           maxProtectedCopyBytes: Number.isFinite(cap) && cap > 0 ? Math.min(cap, DEFAULT_PROTECTED_COPY_BYTES) : DEFAULT_PROTECTED_COPY_BYTES };
}
