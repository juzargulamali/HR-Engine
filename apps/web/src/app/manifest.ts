import type { MetadataRoute } from "next";
import { PWA_BACKGROUND_COLOR, PWA_DESCRIPTION, PWA_NAME, PWA_SHORT_NAME, PWA_SHORTCUTS, PWA_THEME_COLOR } from "@/lib/pwa/config";

/**
 * The web app manifest (served at /manifest.webmanifest, public: it is fetched before sign-in). Static: no credentials, user, tenant or host data, and every address is relative to
 * the same origin. `id` and `scope` are "/" so an installed copy stays the same app if the owner later changes the address (test copies are then re-installed).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: PWA_NAME,
    short_name: PWA_SHORT_NAME,
    description: PWA_DESCRIPTION,
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    theme_color: PWA_THEME_COLOR,
    background_color: PWA_BACKGROUND_COLOR,
    lang: "en",
    categories: ["business", "productivity"],
    icons: [
      { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: PWA_SHORTCUTS.map((s) => ({ name: s.name, short_name: s.short_name, url: s.url })),
  };
}
