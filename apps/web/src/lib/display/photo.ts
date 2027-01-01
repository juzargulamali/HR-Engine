/** Limits for the local wallpaper photo. Pure, so they can be tested. */
export const MAX_BYTES = 32 * 1024 * 1024;
export const MAX_EDGE = 2560;
/** Above this many pixels the decoded picture alone would take several hundred megabytes. */
export const MAX_PIXELS = 100_000_000;
export const PHOTO_TYPES = "image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif";

export class PhotoRefused extends Error {}

export function photoProblem(file: { size: number; type: string }): string | null {
  if (file.size > MAX_BYTES) return "Choose an image under 32 MB.";
  if (!file.size || !/^image\/(jpeg|png|webp|avif|heic|heif)$/i.test(file.type)) return "Choose a JPG, PNG or WebP image.";
  return null;
}

export function scaledSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (!width || !height) throw new PhotoRefused("This image couldn’t open. Try a JPG or PNG copy.");
  if (width * height > MAX_PIXELS) throw new PhotoRefused("This image is too large. Choose a smaller copy.");
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
