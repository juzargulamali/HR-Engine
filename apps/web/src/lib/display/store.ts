/**
 * Display choices of the signed-in shell (Signature design): the background (Glass, Wallpaper, Solid), the spacing and the local photo.
 *
 * The photo lives only in this module's memory, as a down-scaled canvas, for the current tab. It is never uploaded, stored or sent anywhere. It is cleared when
 * the person removes it, when the signed-in shell goes away (sign-out), when another account takes the shell over, and by any full reload. The background and
 * spacing choices are the only things kept in the browser ("photo" is never kept: there is no photo after a reload).
 */
import { MAX_EDGE, PhotoRefused, photoProblem, scaledSize } from "./photo";

export type Surface = "glass" | "photo" | "solid";
export type Density = "comfortable" | "compact";

export interface DisplayState {
  surface: Surface;
  density: Density;
  blur: number;
  tint: number;
  /** The down-scaled photo, or null. */
  photo: HTMLCanvasElement | null;
  /** Counts accepted photos, so a preview knows to redraw. */
  revision: number;
  loading: boolean;
  /** Why the last chosen file was not used. The photo already on screen stays. */
  notice: string;
}

export const DEFAULTS = { blur: 16, tint: 34 } as const;
const KEY = "os-display";

const INITIAL: DisplayState = { surface: "glass", density: "comfortable", blur: DEFAULTS.blur, tint: DEFAULTS.tint, photo: null, revision: 0, loading: false, notice: "" };

let state: DisplayState = INITIAL;
let owner: string | null = null;
let ticket = 0;
const listeners = new Set<() => void>();

export const getDisplay = () => state;
export const getServerDisplay = () => INITIAL;
export function subscribeDisplay(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
function set(patch: Partial<DisplayState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function remember() {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ surface: state.surface === "solid" ? "solid" : "glass", density: state.density }));
  } catch {
    // Private browsing or storage blocked: the choice still applies to this page.
  }
}

/** Called by the shell with the signed-in account. A different account never sees the previous one's photo. */
export function claimDisplay(userId: string) {
  if (owner !== null && owner !== userId) clearPhoto();
  const first = owner !== userId;
  owner = userId;
  if (!first) return;
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as { surface?: unknown; density?: unknown } | null;
    set({ surface: state.photo ? "photo" : saved?.surface === "solid" ? "solid" : "glass", density: saved?.density === "compact" ? "compact" : "comfortable" });
  } catch {
    // Unreadable saved choice: the defaults stand.
  }
}

/** The signed-in shell left the screen (sign-out, session ended): forget the photo. */
export function releaseDisplay() {
  clearPhoto();
  owner = null;
}

export function setDensity(density: Density) {
  set({ density });
  remember();
}
export function setSurface(surface: Surface) {
  if (surface === "photo" && !state.photo) return;
  set({ surface, notice: "" });
  remember();
}
export const setBlur = (blur: number) => set({ blur: Math.min(44, Math.max(0, Math.round(blur))) });
export const setTint = (tint: number) => set({ tint: Math.min(85, Math.max(0, Math.round(tint))) });

export function clearPhoto() {
  ticket += 1;
  if (state.photo) {
    state.photo.width = 0;
    state.photo.height = 0;
  }
  set({ photo: null, loading: false, notice: "", surface: state.surface === "photo" ? "glass" : state.surface, blur: DEFAULTS.blur, tint: DEFAULTS.tint });
}

export function resetDisplay() {
  clearPhoto();
  set({ surface: "glass", density: "comfortable" });
  remember();
}

export function refusePhoto(message: string) {
  ticket += 1;
  set({ loading: false, notice: message });
}

/** Opens one chosen file. A later choice wins over an earlier one still opening; a refused file leaves the photo on screen as it was. */
export async function openPhoto(file: File, decode: (f: File) => Promise<ImageBitmap> = (f) => createImageBitmap(f)) {
  const mine = ++ticket;
  const problem = photoProblem(file);
  if (problem) return set({ loading: false, notice: problem });
  set({ loading: true, notice: "" });
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await decode(file);
    if (mine !== ticket) return;
    const size = scaledSize(bitmap.width, bitmap.height, MAX_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const old = state.photo;
    set({ photo: canvas, revision: state.revision + 1, surface: "photo", loading: false, notice: "" });
    if (old) {
      old.width = 0;
      old.height = 0;
    }
  } catch (error) {
    if (mine === ticket) set({ loading: false, notice: error instanceof PhotoRefused ? error.message : "This image couldn’t open. Try a JPG or PNG copy." });
  } finally {
    bitmap?.close?.();
  }
}
