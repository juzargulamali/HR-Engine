import type { CloudFilePort } from "./types";
import type { SharePort } from "./external-share";
import { SimulatedShares } from "./share-simulator";

/**
 * Where the share actions get their provider from. In this release the ONLY provider is the local stand-in, and only when it is switched on explicitly (M365_SHARE_SIMULATION=local) in an environment
 * that is not a hosted preview or production. Otherwise there is no provider and the actions say plainly that sharing is not connected: nothing is shared and no real Microsoft service is contacted.
 * A live Microsoft provider is deliberately not built here; connecting one is a separate owner step that needs the tenant checks in the owner pack.
 */
let sim: SimulatedShares | null = null;
export function shareProviderFor(env: Record<string, string | undefined> = process.env): { files: CloudFilePort; share: SharePort; shareFolderId: string; simulated: true } | null {
  const hosted = env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview" || env.NODE_ENV === "production" && Boolean(env.VERCEL);
  if (env.M365_SHARE_SIMULATION !== "local" || hosted) return null;
  sim ??= new SimulatedShares();
  return { files: sim.files, share: sim.share, shareFolderId: "local-share-folder", simulated: true };
}
export const resetLocalShareProvider = () => { sim = null; };
