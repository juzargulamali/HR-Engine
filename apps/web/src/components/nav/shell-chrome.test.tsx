/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/sales", useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("next/image", () => ({ default: (p: { alt: string }) => <span data-testid="img" aria-label={p.alt} /> }));
vi.mock("./command-palette", () => ({ CommandPalette: () => <button type="button">Search</button> }));
vi.mock("./user-menu", () => ({ UserMenu: () => null }));
vi.mock("@/components/theme/theme-toggle", () => ({ ThemeToggle: ({ className }: { className?: string }) => <button type="button" className={className}>Theme</button>, ThemeSwitch: () => <div role="group" aria-label="Appearance" /> }));
import { ShellChrome } from "./shell-chrome";

afterEach(cleanup);
const props = { modules: [], showAlertsLink: false, isEmployee: true, clockOpenSince: null, serverNowIso: "2026-11-03T10:00:00Z", fullName: "Fictional", email: "f@example.test", roleLabels: [], signOutSlot: null } as unknown as React.ComponentProps<typeof ShellChrome>;

describe("shell header at 320 px", () => {
  it("the logo link drops out below 360 px (My Day stays in the bottom bar and the menu), the controls keep their coarse tap size, and nothing relies on overflow clipping", () => {
    render(<ShellChrome {...props} />);
    const header = document.querySelector("header")!;
    const logo = screen.getByRole("link", { name: "ENGINIOUS OS, My Day" });
    expect(logo.className).toMatch(/max-\[359px\]:hidden/);
    expect(screen.getByRole("link", { name: "My Day" })).toBeTruthy();                                       // the bottom bar still reaches My Day
    expect(screen.getByRole("button", { name: "Open menu" }).className).toMatch(/pointer-coarse:min-h-\[40px\]!/);
    expect(screen.getByRole("button", { name: "Display and wallpaper" }).className).toMatch(/pointer-coarse:min-w-\[40px\]!/);
    expect(header.className).not.toMatch(/overflow-(hidden|x-hidden|clip)/);
    expect(header.innerHTML).not.toMatch(/overflow-(hidden|x-hidden|clip)/);
  });
});
