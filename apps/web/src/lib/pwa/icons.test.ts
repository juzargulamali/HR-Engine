import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// Launcher icons built by scripts/brand/build-os-app-icons.mjs from the original logo pixels.
const require = createRequire(import.meta.url);
const sharp = require(path.resolve(__dirname, "../../../../../node_modules/sharp")) as typeof import("sharp").default;
const WEB = path.resolve(__dirname, "../../..");
const FILES = {
  i192: path.join(WEB, "public/pwa/icon-192.png"),
  i512: path.join(WEB, "public/pwa/icon-512.png"),
  maskable: path.join(WEB, "public/pwa/icon-maskable-512.png"),
  apple: path.join(WEB, "src/app/apple-icon.png"),
};

async function load(file: string) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
const px = (img: { data: Buffer; width: number }, x: number, y: number): [number, number, number, number] => {
  const i = (y * img.width + x) * 4;
  return [img.data[i] ?? 0, img.data[i + 1] ?? 0, img.data[i + 2] ?? 0, img.data[i + 3] ?? 0];
};
const isChampagne = (p: number[]) => p[0] === 0xeb && p[1] === 0xc5 && p[2] === 0x8d && p[3] === 255;

/** Bounding box of exact champagne pixels. */
function champagneBox(img: { data: Buffer; width: number; height: number }) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (isChampagne(px(img, x, y))) { n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { n, x0, y0, x1, y1 };
}

describe("launcher icons", () => {
  it("have the exact sizes", async () => {
    expect([(await load(FILES.i192)).width, (await load(FILES.i192)).height]).toEqual([192, 192]);
    expect([(await load(FILES.i512)).width, (await load(FILES.i512)).height]).toEqual([512, 512]);
    expect([(await load(FILES.maskable)).width, (await load(FILES.maskable)).height]).toEqual([512, 512]);
    expect([(await load(FILES.apple)).width, (await load(FILES.apple)).height]).toEqual([180, 180]);
  });

  it("any-purpose icons have transparent rounded corners but an opaque centre", async () => {
    for (const f of [FILES.i192, FILES.i512]) {
      const img = await load(f);
      expect(px(img, 0, 0)[3]).toBe(0);
      expect(px(img, img.width - 1, img.height - 1)[3]).toBe(0);
      expect(px(img, img.width >> 1, img.height >> 1)[3]).toBe(255);
    }
  });

  it("maskable icon is full-bleed with artwork inside the central 80% safe zone", async () => {
    const img = await load(FILES.maskable);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) expect(px(img, x, y)[3]).toBe(255);
    // Background is dark navy; anything bright (symbol, OS, brackets) must sit inside 10%..90%.
    const lo = Math.round(img.width * 0.1), hi = Math.round(img.width * 0.9);
    let bright = 0;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const [r, g, b] = px(img, x, y);
      if (Math.max(r, g, b) > 120) {
        bright++;
        if (x < lo || x >= hi || y < lo || y >= hi) throw new Error(`bright pixel outside safe zone at ${x},${y}`);
      }
    }
    expect(bright).toBeGreaterThan(1000);
    // Corners are plain background, not rounded away.
    expect(px(img, 0, 0)[3]).toBe(255);
  });

  it("apple icon has no transparency", async () => {
    const img = await load(FILES.apple);
    for (let i = 3; i < img.data.length; i += 4) expect(img.data[i]).toBe(255);
  });

  it("only the corner brackets are champagne; symbol and OS stay cyan", async () => {
    for (const f of [FILES.i512, FILES.maskable, FILES.apple]) {
      const img = await load(f);
      const box = champagneBox(img);
      expect(box.n).toBeGreaterThan(50);
      // Brackets sit in the lower half, below the symbol, centred horizontally.
      expect(box.y0).toBeGreaterThan(img.height * 0.55);
      expect((box.x0 + box.x1) / 2).toBeGreaterThan(img.width * 0.45);
      expect((box.x0 + box.x1) / 2).toBeLessThan(img.width * 0.55);
      // Bracket arm sample: top-left corner pixel of the box is champagne.
      expect(isChampagne(px(img, box.x0, box.y0))).toBe(true);
      // Symbol region (upper-middle): no pixel is champagne-like (warm: red clearly above blue).
      for (let y = 0; y < Math.floor(img.height * 0.55); y++) for (let x = 0; x < img.width; x++) {
        const [r, , b, a] = px(img, x, y);
        if (a === 255 && r > 150) expect(r - b).toBeLessThan(40);
      }
    }
    // Centre of the symbol's brightest ring/arm is cyan: strong green+blue, low red.
    const big = await load(FILES.i512);
    let cyan = 0;
    for (let y = 0; y < 300; y++) for (let x = 0; x < 512; x++) { const [r, g, b] = px(big, x, y); if (r < 40 && g > 200 && b > 210) cyan++; }
    expect(cyan).toBeGreaterThan(2000);
  });

  it("glass finish keeps the centre dark and full-bleed icons carry no edge ring or glint", async () => {
    for (const f of [FILES.i512, FILES.maskable, FILES.apple]) {
      const img = await load(f);
      // Dark patch between the symbol and the OS brackets stays dark navy.
      const cx = Math.round(img.width * 0.5), cy = Math.round(img.height * 0.6);
      const [r, g, b] = px(img, cx, cy);
      expect(Math.max(r, g, b)).toBeLessThan(70);
    }
    for (const f of [FILES.maskable, FILES.apple]) {
      const img = await load(f);
      // Corners and edges: no bright rim or specular glint (max channel stays navy-dark).
      for (const [x, y] of [[0, 0], [img.width - 1, img.height - 1], [4, 4], [img.width - 5, img.height - 5], [Math.round(img.width * 0.1), Math.round(img.height * 0.1)]]) {
        expect(Math.max(...px(img, x!, y!).slice(0, 3))).toBeLessThan(90);
      }
    }
    // Rounded icon has a light rim at the top-left edge.
    const big = await load(FILES.i512);
    expect(Math.max(...px(big, 256, 2).slice(0, 3))).toBeGreaterThan(80);
  });
});
