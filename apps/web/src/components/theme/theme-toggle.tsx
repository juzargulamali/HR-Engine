"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Theme = "dark" | "light";

const STORAGE_KEY = "theme";
// Same-tab instances (header icon + user-menu row) don't share React state,
// so without this a toggle in one place would leave the other showing the
// stale icon/label until it happened to remount. The "storage" event alone
// only fires in OTHER tabs, never the tab that made the change.
const THEME_CHANGE_EVENT = "enginious:theme-change";

function readStoredTheme(): Theme {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function applyTheme(theme: Theme) {
  if (theme === "light") {
    document.documentElement.setAttribute("data-theme", "light");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
}

/**
 * Dark is the app-wide default (see globals.css) — this only ever adds
 * data-theme="light" when someone explicitly picks it, and remembers that
 * choice per browser via localStorage. The inline script in layout.tsx
 * applies the stored choice before paint so there's no dark-then-light
 * flash on load.
 */
function useThemeChoice() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    let cancelled = false;
    function sync() {
      if (!cancelled) setTheme(readStoredTheme());
    }
    // Deferred a tick rather than calling setState synchronously in the
    // effect body — same reason the original version of this component did.
    Promise.resolve().then(sync);
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      cancelled = true;
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  function choose(next: Theme) {
    if (next === theme) return;
    setTheme(next);
    // Colours ease for a moment (a class that os-signature.css styles, removed again at once); the layout never moves. With reduced motion the class is never added: the theme changes at once.
    const root = document.documentElement;
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      root.classList.add("os-theme-switching");
      window.setTimeout(() => root.classList.remove("os-theme-switching"), 260);
    }
    applyTheme(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private browsing / storage blocked — the toggle still works for this page view, just won't persist.
    }
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  }

  return { theme, choose };
}

/** The two appearances by name: Crystal is the light theme and Obsidian the dark one. Same saved choice as before. */
export function ThemeSwitch({ className }: { className?: string }) {
  const { theme, choose } = useThemeChoice();
  return (
    <div role="group" aria-label="Appearance" className={cn("os-switches os-studio inline-flex", className)}>
      {(
        [
          ["light", "Crystal", "os-swatch-crystal"],
          ["dark", "Obsidian", "os-swatch-obsidian"],
        ] as const
      ).map(([id, label, swatch]) => (
        <button key={id} type="button" aria-pressed={theme === id} onClick={() => choose(id)} className="os-switch">
          <i className={cn("os-swatch", swatch)} aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}

export function ThemeToggle({ variant = "icon", className }: { variant?: "icon" | "menu-item"; className?: string }) {
  const { theme, choose } = useThemeChoice();
  const toggle = () => choose(theme === "light" ? "dark" : "light");

  const isLight = theme === "light";
  const label = isLight ? "Switch to dark mode" : "Switch to light mode";

  if (variant === "menu-item") {
    return (
      <button
        type="button"
        role="menuitem"
        onClick={toggle}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
      >
        <span className="flex items-center gap-2">
          {isLight ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
          Appearance
        </span>
        <span className="text-sm text-muted-foreground">{isLight ? "Light" : "Dark"}</span>
      </button>
    );
  }

  return (
    <Button type="button" variant="ghost" size="sm" onClick={toggle} aria-label={label} title={label} className={cn("h-9 w-9 px-0", className)}>
      {isLight ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
    </Button>
  );
}
