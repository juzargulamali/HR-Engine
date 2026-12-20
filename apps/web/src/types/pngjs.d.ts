// pngjs is installed as a dependency of the qrcode package; only the test that decodes the rendered QR reads a PNG with it.
declare module "pngjs" {
  export const PNG: { sync: { read(buffer: Buffer): { width: number; height: number; data: Uint8Array } } };
}
