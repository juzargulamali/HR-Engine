"use client";

import { useEffect, useRef } from "react";
import { claimDisplay, releaseDisplay } from "@/lib/display/store";
import { useDisplay } from "./use-display";

/**
 * The background behind the signed-in shell, and the one place that writes the display choices onto <html> (data-os-surface, data-os-density).
 * The photo is the canvas the store already scaled down, placed in one fixed layer; blur and tint are CSS on that layer only.
 */
export function WallpaperLayer({ userId }: { userId: string }) {
  const { surface, density, blur, tint, photo, revision } = useDisplay();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    claimDisplay(userId);
  }, [userId]);
  useEffect(
    () => () => {
      releaseDisplay();
      delete document.documentElement.dataset.osSurface;
      delete document.documentElement.dataset.osDensity;
    },
    [],
  );
  useEffect(() => {
    document.documentElement.dataset.osSurface = surface;
    document.documentElement.dataset.osDensity = density;
  }, [surface, density]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    el.replaceChildren(...(photo && surface === "photo" ? [photo] : []));
  }, [photo, revision, surface]);

  return (
    <div
      ref={host}
      aria-hidden
      data-testid="wallpaper-layer"
      className="os-paper"
      hidden={surface !== "photo"}
      style={{ "--os-frost": `${blur}px`, "--os-edge-bleed": `${-Math.ceil(blur * 2.6)}px`, "--os-veil": tint / 100 } as React.CSSProperties}
    />
  );
}
