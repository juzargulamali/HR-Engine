/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BYTES, PhotoRefused, photoProblem, scaledSize } from "./photo";
import { claimDisplay, clearPhoto, getDisplay, openPhoto, releaseDisplay, resetDisplay, setBlur, setSurface, setTint } from "./store";

const file = (name = "a.jpg", type = "image/jpeg", size = 1000) => ({ name, type, size }) as File;
const bitmap = (width = 400, height = 300) => ({ width, height, close: vi.fn() }) as unknown as ImageBitmap;

beforeEach(() => {
  releaseDisplay();
  resetDisplay();
  window.localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
});

describe("photo limits", () => {
  it("refuses oversize, empty and unsupported files", () => {
    expect(photoProblem({ size: MAX_BYTES + 1, type: "image/jpeg" })).toMatch(/under 32 MB/);
    expect(photoProblem({ size: 0, type: "image/jpeg" })).toMatch(/JPG, PNG or WebP/);
    expect(photoProblem({ size: 10, type: "image/svg+xml" })).toMatch(/JPG, PNG or WebP/);
    expect(photoProblem({ size: 10, type: "image/png" })).toBeNull();
  });
  it("scales the long edge down and refuses enormous pictures", () => {
    expect(scaledSize(5120, 2560, 2560)).toEqual({ width: 2560, height: 1280 });
    expect(scaledSize(800, 600, 2560)).toEqual({ width: 800, height: 600 });
    expect(() => scaledSize(20000, 20000, 2560)).toThrow(PhotoRefused);
    expect(() => scaledSize(0, 100, 2560)).toThrow(PhotoRefused);
  });
});

describe("display store", () => {
  it("shows an accepted photo, and keeps it when a later file is refused or cannot open", async () => {
    await openPhoto(file(), async () => bitmap());
    const first = getDisplay().photo;
    expect(getDisplay().surface).toBe("photo");
    await openPhoto(file("a.gif", "image/gif"), async () => bitmap());
    expect(getDisplay()).toMatchObject({ photo: first, surface: "photo" });
    expect(getDisplay().notice).toMatch(/JPG, PNG or WebP/);
    await openPhoto(file(), async () => { throw new Error("corrupt"); });
    expect(getDisplay().photo).toBe(first);
    expect(getDisplay().notice).toMatch(/couldn’t open/);
  });
  it("the later choice wins over an earlier one still opening", async () => {
    let finishSlow!: (b: ImageBitmap) => void;
    const slow = openPhoto(file("slow.jpg"), () => new Promise<ImageBitmap>((r) => { finishSlow = r; }));
    await openPhoto(file("fast.jpg"), async () => bitmap(100, 100));
    finishSlow(bitmap(900, 900));
    await slow;
    expect(getDisplay().photo?.width).toBe(100);
  });
  it("a removed photo stays removed even if it was still opening", async () => {
    let finish!: (b: ImageBitmap) => void;
    const pending = openPhoto(file(), () => new Promise<ImageBitmap>((r) => { finish = r; }));
    clearPhoto();
    finish(bitmap());
    await pending;
    expect(getDisplay().photo).toBeNull();
  });
  it("another account, and sign-out, forget the photo", async () => {
    claimDisplay("one");
    await openPhoto(file(), async () => bitmap());
    claimDisplay("two");
    expect(getDisplay().photo).toBeNull();
    await openPhoto(file(), async () => bitmap());
    releaseDisplay();
    expect(getDisplay().photo).toBeNull();
    expect(getDisplay().surface).toBe("glass");
  });
  it("only the background and spacing are kept in the browser; ranges are bounded", async () => {
    await openPhoto(file(), async () => bitmap());
    setSurface("photo");
    expect(window.localStorage.getItem("os-display")).toBe(JSON.stringify({ surface: "glass", density: "comfortable" }));
    setBlur(999); setTint(-4);
    expect(getDisplay()).toMatchObject({ blur: 44, tint: 0 });
  });
});
