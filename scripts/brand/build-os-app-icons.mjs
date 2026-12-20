// Builds the ENGINIOUS OS installable-app launcher icons ("Obsidian Glass") from the ORIGINAL Enginious logo file
// (apps/web/public/brand/enginious-logo.png). Nothing is traced, sampled from a reference image, or redrawn:
//   - the symbol is the original raster, its two original tones remapped to two brighter cyan tones (as in build-os-lockups.mjs);
//   - "OS" is made from the original lettering's own O and S glyphs, flat cyan;
//   - drawn shapes are only: the navy base, four plain corner-bracket rectangles (Champagne #EBC58D, brackets only),
//     a soft curved reflection (upper left; subtle on full-bleed variants) and, on the rounded variants only, a fine bevelled rim with two specular glints.
// Outputs:
//   apps/web/public/pwa/icon-192.png, icon-512.png     rounded-square artwork on transparent corners ("any" purpose)
//   apps/web/public/pwa/icon-maskable-512.png          full-bleed navy square, artwork inside the central 80% safe zone
//   apps/web/src/app/apple-icon.png                    180x180 full-bleed square, no transparency (iOS rounds it)
// Limit: the original symbol is 255x181 px. At 512 it is enlarged about 1.3x with lanczos3 (see docs/os-branding.md).
// Run:  node scripts/brand/build-os-app-icons.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const sharp = require("sharp");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = path.join(ROOT, "apps/web/public/brand/enginious-logo.png");

// Same measured crops as build-os-lockups.mjs.
const ICON = { x: 70, y: 8, w: 255, h: 181 };
const WORD = { y: 214, h: 49 };
const LETTER_O = { x: 286, w: 61 };
const LETTER_S = { x: 411, w: 46 };
const ORIG_DARK = [24, 88, 104];
const ORIG_CYAN = [38, 168, 180];
const TO = { dark: [10, 150, 172], cyan: [0, 226, 240] }; // brighter than the lockup tones so the mark glows on obsidian
const OS_RGB = [0, 226, 240];
const CHAMPAGNE = "#EBC58D";

const raw = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = raw.info.width;
function crop(x, y, w, h) {
  const out = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) raw.data.copy(out, j * w * 4, ((y + j) * W + x) * 4, ((y + j) * W + x + w) * 4);
  return out;
}
const png = (buf, w, h) => sharp(buf, { raw: { width: w, height: h, channels: 4 } });
const lerp = (a, b, t) => Math.round(a + (b - a) * t);
function remapSymbol(buf) {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i += 4) {
    const t = Math.max(0, Math.min(1, (out[i + 1] - ORIG_DARK[1]) / (ORIG_CYAN[1] - ORIG_DARK[1])));
    for (let c = 0; c < 3; c++) out[i + c] = lerp(TO.dark[c], TO.cyan[c], t);
  }
  return out;
}
function flat(buf, rgb) {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i += 4) { out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2]; }
  return out;
}

/**
 * kind "rounded": transparent corners, polished edge. kind "bleed": full square, no transparency/rounding.
 * k: artwork scale about the centre (1 = reference layout; maskable uses 0.8 to sit inside the safe zone).
 */
async function render(S, kind, k, file) {
  const P = (u) => Math.round((0.5 + (u - 0.5) * k) * S); // tile fraction -> pixel
  const L = (u) => Math.round(u * k * S); // length
  const rounded = kind === "rounded";
  const r = Math.round(S * 0.22);

  // Glass reflection: a broad soft curved band from the upper-left, fading toward the centre (kept off the symbol's
  // dark core). Rounded icons get a stronger band with a faint crisp lower edge; full-bleed icons keep it subtle.
  const a1 = rounded ? 0.21 : 0.08, a2 = rounded ? 0.06 : 0.025;
  const band = `M0 ${S * 0.04} C${S * 0.12} 0 ${S * 0.3} 0 ${S * 0.8} 0 C${S * 0.66} ${S * 0.07} ${S * 0.36} ${S * 0.2} ${S * 0.2} ${S * 0.38} C${S * 0.1} ${S * 0.5} ${S * 0.03} ${S * 0.62} 0 ${S * 0.74} Z`;
  const base = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs>
    <radialGradient id="g" cx="50%" cy="48%" r="75%"><stop offset="0" stop-color="#030812"/><stop offset="0.55" stop-color="#071326"/><stop offset="1" stop-color="#0d2745"/></radialGradient>
    <linearGradient id="v" x1="0" y1="0" x2="0.75" y2="0.9"><stop offset="0" stop-color="#bfe4ff" stop-opacity="${a1}"/><stop offset="0.55" stop-color="#8cc4f0" stop-opacity="${a2}"/><stop offset="1" stop-color="#8cc4f0" stop-opacity="0.01"/></linearGradient>
    <linearGradient id="vl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfeaff" stop-opacity="${rounded ? 0.2 : 0}"/><stop offset="1" stop-color="#cfeaff" stop-opacity="0"/></linearGradient>
    <radialGradient id="lr" cx="88%" cy="92%" r="55%"><stop offset="0" stop-color="#5fc8e8" stop-opacity="${rounded ? 0.16 : 0.05}"/><stop offset="1" stop-color="#5fc8e8" stop-opacity="0"/></radialGradient>
  </defs><rect width="${S}" height="${S}" fill="url(#g)"/>
  <rect width="${S}" height="${S}" fill="url(#lr)"/>
  <path d="${band}" fill="url(#v)"/>
  <path d="M${S * 0.8} 0 C${S * 0.66} ${S * 0.07} ${S * 0.36} ${S * 0.2} ${S * 0.2} ${S * 0.38} C${S * 0.1} ${S * 0.5} ${S * 0.03} ${S * 0.62} 0 ${S * 0.74}" fill="none" stroke="url(#vl)" stroke-width="${Math.max(1, S / 340)}"/></svg>`);

  const symW = L(0.66), symH = Math.round((symW * ICON.h) / ICON.w);
  const sym = await png(remapSymbol(crop(ICON.x, ICON.y, ICON.w, ICON.h)), ICON.w, ICON.h).resize(symW, symH, { kernel: "lanczos3" }).png().toBuffer();
  const symLeft = Math.round(S / 2 - symW / 2), symTop = P(0.15);

  const gH = L(0.11);
  const glyph = async (g) => {
    const w = Math.round((g.w * gH) / WORD.h);
    return { w, buf: await png(flat(crop(g.x, WORD.y, g.w, WORD.h), OS_RGB), g.w, WORD.h).resize(w, gH, { kernel: "lanczos3" }).png().toBuffer() };
  };
  const o = await glyph(LETTER_O), s = await glyph(LETTER_S);
  const gap = Math.max(2, L(0.02));
  const boxW = L(0.38), boxH = L(0.2), boxL = Math.round(S / 2 - boxW / 2), boxT = P(0.665);
  const gx = Math.round(S / 2 - (o.w + gap + s.w) / 2), gy = boxT + Math.round((boxH - gH) / 2);
  const arm = Math.round(boxH * 0.34), t = Math.max(2, L(0.016));
  const rect = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${CHAMPAGNE}"/>`;
  const l = boxL, rr = boxL + boxW, tp = boxT, bt = boxT + boxH;
  const brackets = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}">${[
    rect(l, tp, arm, t), rect(l, tp, t, arm), rect(rr - arm, tp, arm, t), rect(rr - t, tp, t, arm),
    rect(l, bt - t, arm, t), rect(l, bt - arm, t, arm), rect(rr - arm, bt - t, arm, t), rect(rr - t, bt - arm, t, arm),
  ].join("")}</svg>`);

  const layers = [
    { input: sym, left: symLeft, top: symTop },
    { input: o.buf, left: gx, top: gy },
    { input: s.buf, left: gx + o.w + gap, top: gy },
    { input: brackets, left: 0, top: 0 },
  ];
  if (rounded) {
    // Fine bevelled rim: thin light cyan/blue border, brightest at top-left and bottom-right, plus a dim inner line.
    const sw = Math.max(1, Math.max(2, Math.round(S / 170)));
    const h = sw / 2;
    const gl = S * 0.034; // glint half-length
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs>
      <linearGradient id="e" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d4efff" stop-opacity="0.95"/><stop offset="0.25" stop-color="#6fb4e6" stop-opacity="0.7"/><stop offset="0.5" stop-color="#1f4f7c" stop-opacity="0.5"/><stop offset="0.75" stop-color="#3f9fcf" stop-opacity="0.75"/><stop offset="1" stop-color="#bfeeff" stop-opacity="0.95"/></linearGradient>
      <linearGradient id="e2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7fc4ff" stop-opacity="0.35"/><stop offset="0.5" stop-color="#0a2a4a" stop-opacity="0.15"/><stop offset="1" stop-color="#7fe0ff" stop-opacity="0.35"/></linearGradient>
      <radialGradient id="gt" r="50%"><stop offset="0" stop-color="#fff" stop-opacity="0.95"/><stop offset="0.3" stop-color="#cdeaff" stop-opacity="0.5"/><stop offset="1" stop-color="#cdeaff" stop-opacity="0"/></radialGradient>
      <radialGradient id="gb" r="50%"><stop offset="0" stop-color="#fff" stop-opacity="0.7"/><stop offset="0.35" stop-color="#bff0ff" stop-opacity="0.3"/><stop offset="1" stop-color="#bff0ff" stop-opacity="0"/></radialGradient></defs>
      <rect x="${h}" y="${h}" width="${S - sw}" height="${S - sw}" rx="${r - h}" fill="none" stroke="url(#e)" stroke-width="${sw}"/>
      <rect x="${sw * 2.5}" y="${sw * 2.5}" width="${S - sw * 5}" height="${S - sw * 5}" rx="${r - sw * 2.5}" fill="none" stroke="url(#e2)" stroke-width="${Math.max(1, sw * 0.7)}"/>
      <ellipse cx="${S * 0.098}" cy="${S * 0.098}" rx="${gl * 2.2}" ry="${gl * 0.8}" transform="rotate(-45 ${S * 0.098} ${S * 0.098})" fill="url(#gt)"/>
      <ellipse cx="${S * 0.902}" cy="${S * 0.902}" rx="${gl * 1.8}" ry="${gl * 0.7}" transform="rotate(-45 ${S * 0.902} ${S * 0.902})" fill="url(#gb)"/></svg>`), left: 0, top: 0 });
  }
  let img = sharp(base).composite(layers).removeAlpha();
  let buf = await img.png().toBuffer();
  if (rounded) {
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><rect width="${S}" height="${S}" rx="${r}" fill="#fff"/></svg>`);
    buf = await sharp(buf).ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png({ compressionLevel: 9 }).toBuffer();
  } else {
    buf = await sharp(buf).removeAlpha().png({ compressionLevel: 9 }).toBuffer();
  }
  await sharp(buf).toFile(file);
  console.log(`${path.relative(ROOT, file)} ${S}x${S} (${kind})`);
}

const PWA = path.join(ROOT, "apps/web/public/pwa");
await render(192, "rounded", 1, path.join(PWA, "icon-192.png"));
await render(512, "rounded", 1, path.join(PWA, "icon-512.png"));
await render(512, "bleed", 0.8, path.join(PWA, "icon-maskable-512.png"));
await render(180, "bleed", 0.94, path.join(ROOT, "apps/web/src/app/apple-icon.png"));
