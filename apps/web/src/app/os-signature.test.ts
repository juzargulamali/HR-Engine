import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guards the ENGINIOUS Signature foundation (os-signature.css) at the source: the density change is scoped to signed-in pages, uses a percentage of the browser's own
 * font size (no zoom, no scale transform on the page), keeps the 12px secondary-text floor, and the offsets that must line up with the header and the floating controls
 * come from shared tokens (a hard-coded 64px or 4rem was how a panel used to drift under the top bar).
 */
const here = import.meta.dirname;
const read = (rel: string) => readFileSync(path.join(here, rel), "utf8");
const sig = read("os-signature.css");
const design = read("os-design.css");
const code = (rel: string) => read(path.join("..", rel));

describe("Signature sizing", () => {
  it("the root size is a percentage under html:has(.os-signature), never a fixed pixel size and never on a bare html or body rule", () => {
    expect(sig).toMatch(/html:has\(\.os-signature\) \{\s*--os-scale: 0\.9;\s*font-size: calc\(100% \* var\(--os-scale\)\);/);
    expect(sig).not.toMatch(/(^|\n)\s*(html|body)\s*\{[^}]*font-size/);
    expect(sig).not.toMatch(/font-size:\s*\d+(\.\d+)?px\s*;\s*\n?\s*--os-gap/);
  });
  it("phone keeps 100% and tablet is 95%", () => {
    expect(sig).toMatch(/max-width: 39\.99rem\) \{\s*html:has\(\.os-signature\) \{ --os-scale: 1;/);
    expect(sig).toMatch(/max-width: 63\.99rem\) \{ html:has\(\.os-signature\) \{ --os-scale: 0\.95;/);
  });
  it("no CSS zoom anywhere, and no scale transform on html, body or the page wrappers", () => {
    expect(sig + design).not.toMatch(/(^|[;{\s])zoom\s*:/);
    expect(sig).not.toMatch(/(html|body|\.os-v2|\.os-workspace|\.os-main)\s*\{[^}]*transform\s*:/);
  });
  it("text-xs cannot go below 12px", () => {
    expect(sig).toContain("--text-xs: max(12px, 0.75rem);");
  });
  it("the status words and avatars keep a 12px floor", () => {
    expect(design).toMatch(/\.os-badge \{[^}]*font-size: max\(12px, 0\.8125rem\)/s);
    expect(design).toMatch(/\.os-pill \{[^}]*font-size: max\(12px, 0\.8125rem\)/s);
    expect(design).toMatch(/\.os-avatar \{[^}]*font-size: max\(12px, 0\.6875rem\)/s);
  });
  it("everything in the Signature file is scoped to signed-in pages (.os-v2), the shell classes, or a class the shell adds", () => {
    const bare = [...sig.matchAll(/(?:^|\n)(html|body|:root)\s*\{/g)];
    expect(bare).toHaveLength(0);
  });
});

describe("Signature layout tokens replace the old hard-coded offsets", () => {
  it("the record panel no longer uses lg:top-16 or a fixed 64px offset", () => {
    expect(code("components/workspace/side-panel.tsx")).not.toMatch(/top-16|top-\[64px\]/);
    expect(design).not.toMatch(/top:\s*64px/);
    expect(sig).toMatch(/top: calc\(var\(--os-header-h\)/);
  });
  it("the header and the bottom bar take their size from the tokens", () => {
    const shell = code("components/nav/shell-chrome.tsx");
    expect(shell).not.toMatch(/lg:h-16|\bh-14\b/);
    expect(shell).toContain("min-h-[var(--os-bottomnav-h)]");
    expect(sig).toMatch(/\.os-topbar \{ height: var\(--os-header-h\); \}/);
  });
  it("the Chat and JARVIS buttons are placed by the shared tokens, not by their own numbers", () => {
    const chat = code("components/chat/chat-launcher.tsx");
    const jarvis = code("components/jarvis/jarvis-launcher.tsx");
    expect(chat).not.toContain("bottom-[9.25rem]");
    expect(chat).toContain("os-fab-chat");
    expect(jarvis).not.toContain("max-lg:bottom-24");
    expect(jarvis).toContain("os-fab-jarvis");
    expect(sig).toMatch(/\.os-fab-chat \{ right: var\(--os-fab-right\); bottom: var\(--os-fab-bottom\);/);
  });
  it("the sidebar widths come from tokens", () => {
    const nav = code("components/nav/sidebar-nav.tsx");
    expect(nav).toContain("w-[var(--os-rail-w)]");
    expect(nav).toContain("w-[var(--os-sidebar-w)]");
  });
});

describe("Protected pages", () => {
  it("/tv does not take the Signature sizing: its page and stylesheet use neither the tokens nor the .os-v2 wrapper", () => {
    const tvCss = code("app/tv/tv.css");
    const tvPage = code("app/tv/page.tsx");
    expect(tvCss).not.toContain("--os-");
    expect(tvPage).not.toContain("os-v2");
    expect(tvPage).not.toContain("OsScope");
  });
  it("the sign-in pages never render the Signature shell, and no density or palette rule is keyed on .os-v2 (which they use)", () => {
    for (const p of ["login", "forgot-password", "reset-password", "set-password"]) {
      const src = code(`app/${p}/page.tsx`);
      expect(src).not.toContain("OsScope");
      expect(src).not.toContain("os-signature");
    }
    expect(code("components/auth/auth-page-shell.tsx")).not.toContain("os-signature");
    expect(sig).not.toMatch(/html[^{]*:has\(\.os-v2\)/);
    expect(code("components/nav/app-shell.tsx")).toContain("os-signature");
  });
});
