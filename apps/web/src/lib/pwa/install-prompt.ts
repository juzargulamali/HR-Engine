"use client";

import { useSyncExternalStore } from "react";

/** The browser's own install prompt (Chrome, Edge, Android). Not in the standard typings. */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * ONE shared holder for the browser's install prompt. The signed-in shell mounts two account menus (the desktop sidebar and the phone drawer), so the prompt cannot live in one menu's
 * state: a prompt can be used once, and the other menu would still offer it after it was spent (for example after resizing from a desktop to a phone width). The event is kept here,
 * both menus read it, and using it (or `appinstalled`) clears it for both. Nothing is shown or started until the person presses Install now.
 */
let held: BeforeInstallPromptEvent | null = null;
let listening = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((s) => s());

export function listenForInstallPrompt(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); held = e as BeforeInstallPromptEvent; notify(); });
  window.addEventListener("appinstalled", () => { held = null; notify(); });
}
export const getInstallPrompt = () => held;
export function clearInstallPrompt(): void { held = null; notify(); }
export function resetInstallPromptForTests(): void { held = null; listening = false; notify(); }
export function useInstallPrompt(): BeforeInstallPromptEvent | null {
  return useSyncExternalStore((l) => { subs.add(l); return () => { subs.delete(l); }; }, () => held, () => null);
}
