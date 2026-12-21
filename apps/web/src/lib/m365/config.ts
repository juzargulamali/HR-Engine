// The Microsoft file integration is OFF unless explicitly switched on, in every environment including Preview. Reading the configuration never touches the network.
export type M365Config =
  | { enabled: false; reason: string }
  | { enabled: true; tenantId: string; siteId: string; driveId: string; clientId: string; maxProtectedCopyBytes: number; /** Object ids of the people or groups expected to see the Protected area (M365_PROTECTED_OWNER_IDS, comma list). Empty when not configured. */ protectedOwnerIds: string[]; /** Temporary founder-only diagnostic: only true when M365_DIAGNOSTIC=1 AND VERCEL_ENV is production. Default off. */ diagnostic: boolean };

export const DEFAULT_PROTECTED_COPY_BYTES = 50 * 1024 * 1024;   // the pilot verifies small exports only; big media stays in Microsoft and is never relayed

export function readM365Config(env: Record<string, string | undefined>): M365Config {
  if (env.M365_FILES_ENABLED !== "1") return { enabled: false, reason: "The Microsoft file integration is switched off." };
  // Preview and every non-production environment needs its own explicit second switch, so a copied production setting never turns a Preview on by accident.
  // The real service is reached only from an environment that NAMES itself: production, or preview/development with the explicit second switch. An absent or unknown VERCEL_ENV (a laptop, a
  // CI job, a typo) is never "production": the real adapter is not selected. The local test adapter (runtime.ts) is the only thing a machine without VERCEL_ENV may use.
  const known = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development";
  if (!known) return { enabled: false, reason: "The Microsoft file integration is off because this environment is not identified as a hosted one." };
  if (env.VERCEL_ENV !== "production" && env.M365_FILES_ENABLED_NONPROD !== "1") return { enabled: false, reason: "The Microsoft file integration is off outside production." };
  const need = ["M365_TENANT_ID", "M365_SITE_ID", "M365_DRIVE_ID", "M365_CLIENT_ID"] as const;
  const missing = need.filter((k) => !env[k]);
  if (missing.length) return { enabled: false, reason: `The Microsoft file integration is not fully configured (missing ${missing.join(", ")}).` };
  const cap = Number(env.M365_MAX_PROTECTED_COPY_BYTES);
  const protectedOwnerIds = (env.M365_PROTECTED_OWNER_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const diagnostic = env.M365_DIAGNOSTIC === "1" && env.VERCEL_ENV === "production";
  return { enabled: true, protectedOwnerIds, diagnostic, tenantId: env.M365_TENANT_ID!, siteId: env.M365_SITE_ID!, driveId: env.M365_DRIVE_ID!, clientId: env.M365_CLIENT_ID!,
           maxProtectedCopyBytes: Number.isFinite(cap) && cap > 0 ? Math.min(cap, DEFAULT_PROTECTED_COPY_BYTES) : DEFAULT_PROTECTED_COPY_BYTES };
}
