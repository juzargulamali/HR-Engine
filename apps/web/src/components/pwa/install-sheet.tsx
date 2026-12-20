"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Download, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { clearInstallPrompt, listenForInstallPrompt, useInstallPrompt, type BeforeInstallPromptEvent } from "@/lib/pwa/install-prompt";
export type { BeforeInstallPromptEvent };
import { GUIDE_ORDER, INSTALL_GUIDES, detectPlatform, isStandaloneDisplay, type PlatformKey } from "@/lib/pwa/platform";

/**
 * "Install Enginious OS": a lightweight help sheet, opened only when the person asks. It never installs by itself and never nags: closing it leaves nothing behind.
 * `nativePrompt` is the browser's install action when the browser offers one right now; otherwise only the platform's own steps are shown.
 * `qrUrl` is the approved staff address (null until the owner approves it): without it no QR is drawn.
 */
export function InstallSheet({ open, onClose, platform, nativePrompt, onNativeDone, qrUrl }: { open: boolean; onClose: () => void; platform: PlatformKey; nativePrompt: BeforeInstallPromptEvent | null; onNativeDone: () => void; qrUrl: string | null }) {
  const [showOthers, setShowOthers] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const guide = INSTALL_GUIDES[platform];
  const others = GUIDE_ORDER.filter((k) => k !== platform);

  async function install() {
    if (!nativePrompt) return;
    setMessage(null);
    try {
      await nativePrompt.prompt();
      const choice = await nativePrompt.userChoice;
      setMessage(choice.outcome === "accepted" ? "Installing. You can close this." : "No problem. You can install later from this menu.");
    } catch {
      setMessage("The browser could not start the installation. Use the steps below instead.");
    }
    onNativeDone(); // a prompt event can be used once
  }

  return (
    <Modal open={open} onClose={onClose} title="Install Enginious OS" description="Optional. Enginious OS works in your browser as it always has. Installing adds an icon that opens My Day in its own window.">
      <div className="space-y-4 text-sm" data-testid="install-sheet">
        {nativePrompt ? (
          <Button type="button" className="min-h-11 w-full sm:w-auto" onClick={() => void install()} data-testid="install-native">
            <Download className="h-4 w-4" aria-hidden /> Install now
          </Button>
        ) : null}
        {message ? <p role="status" data-testid="install-message">{message}</p> : null}
        <section aria-labelledby="install-this-device">
          <h3 id="install-this-device" className="font-medium">{guide.title}</h3>
          <ol className="mt-1 list-decimal space-y-1 pl-5">{guide.steps.map((s) => <li key={s}>{s}</li>)}</ol>
          {guide.fallback ? <p className="mt-2 text-muted-foreground" data-testid="install-fallback">{guide.fallback}</p> : null}
        </section>
        <div>
          <button type="button" className="text-sm underline underline-offset-2" aria-expanded={showOthers} onClick={() => setShowOthers((v) => !v)} data-testid="install-others-toggle">
            {showOthers ? "Hide other devices" : "Show other devices"}
          </button>
          {showOthers ? (
            <div className="mt-2 space-y-3" data-testid="install-others">
              {others.map((k) => (
                <section key={k}>
                  <h4 className="font-medium">{INSTALL_GUIDES[k].title}</h4>
                  <ol className="mt-1 list-decimal space-y-1 pl-5">{INSTALL_GUIDES[k].steps.map((s) => <li key={s}>{s}</li>)}</ol>
                </section>
              ))}
            </div>
          ) : null}
        </div>
        {qrUrl ? <PhoneQr url={qrUrl} /> : null}
      </div>
    </Modal>
  );
}

/** A QR for the approved public address only. It carries just that address: no session, token or user. Drawn in the browser by the qrcode package already used for labels. */
export function PhoneQr({ url }: { url: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then((m) => m.toDataURL(url, { margin: 2, width: 220, errorCorrectionLevel: "M" }))
      .then((d) => { if (live) setSrc(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [url]);
  return (
    <section aria-labelledby="install-phone" className="rounded-md border border-border p-3" data-testid="install-qr-section">
      <h3 id="install-phone" className="flex items-center gap-2 font-medium"><Smartphone className="h-4 w-4" aria-hidden /> Install on your phone</h3>
      <p className="mt-1 text-muted-foreground">Point your phone camera at this code. It only opens the Enginious OS address; you still sign in on the phone.</p>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} width={220} height={220} alt={`QR code for ${url}`} className="mt-2 rounded bg-white" data-testid="install-qr" />
      ) : failed ? (
        <p className="mt-2" role="status">The code could not be drawn. Open {url} on your phone instead.</p>
      ) : (
        <p className="mt-2 text-muted-foreground">Preparing the code…</p>
      )}
    </section>
  );
}

/**
 * The account-menu item. Hidden when the page already runs as the installed app. The browser's install prompt is remembered quietly if the browser fires it; nothing is shown
 * until the person opens the sheet.
 */
export function InstallEntry({ qrUrl, userAgent, maxTouchPoints, standalone, onActivate }: { qrUrl: string | null; userAgent?: string; maxTouchPoints?: number; standalone?: boolean; onActivate?: () => void }) {
  const [open, setOpen] = useState(false);
  const entry = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [reported, setReported] = useState(false); // the browser said the app was just installed
  const nativePrompt = useInstallPrompt(); // shared by both mounted account menus, cleared for both once used
  // Read from the browser, not from the server render: false on the server so the menu always hydrates the same way.
  const inApp = useSyncExternalStore(
    () => () => undefined,
    () => standalone ?? isStandaloneDisplay(window as unknown as Parameters<typeof isStandaloneDisplay>[0]),
    () => false,
  );

  useEffect(() => {
    listenForInstallPrompt();
    const onInstalled = () => setReported(true);
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, []);

  if (inApp || reported) return null;
  // The sheet only exists after a tap, so the platform is read from the browser then (never during the server render).
  const platform: PlatformKey = open ? detectPlatform(userAgent ?? navigator.userAgent, maxTouchPoints ?? navigator.maxTouchPoints ?? 0) : "other";
  const closeSheet = () => {
    setOpen(false);
    // The menu item that opened the sheet is inside a closed (inert) menu: return the keyboard to the visible account button of the same menu instead.
    const t = trigger.current; trigger.current = null;
    requestAnimationFrame(() => { if (t && t.isConnected) t.focus(); });
  };
  return (
    <>
      <button
        ref={entry}
        type="button"
        role="menuitem"
        onClick={() => {
          trigger.current = entry.current?.closest<HTMLElement>('[role="menu"]')?.parentElement?.querySelector<HTMLElement>("button[aria-expanded]") ?? null;
          setOpen(true);
          onActivate?.();
        }}
        data-testid="install-entry"
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
      >
        <Download className="h-4 w-4 text-muted-foreground" aria-hidden />
        Install Enginious OS
      </button>
      {/* Outside the menu: a closed menu is inert, and an inert parent would make the sheet unusable. */}
      {open ? createPortal(<InstallSheet open onClose={closeSheet} platform={platform} nativePrompt={nativePrompt} onNativeDone={clearInstallPrompt} qrUrl={qrUrl} />, document.body) : null}
    </>
  );
}
