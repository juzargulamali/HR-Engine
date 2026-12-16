// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...(rest as Record<string, unknown>)}>{children}</a> }));

import { ProjectHeader, bandMonogram, bandSeed } from "./project-header";

afterEach(cleanup);

// Fictional data only.
const props = { reference: "PRJ-0007", title: "Fictional Heritage Expo", company: "Enginious Test Co", meta: <span>Project Manager: Dina Pm</span>, teamNames: ["Dina Pm", "Eli Eng"], teamHref: "/projects/p1/people", feedbackHref: "/projects/p1/changes" };

describe("bandSeed", () => {
  it("is stable for a reference and stays inside the ranges the artwork expects", () => {
    expect(bandSeed("PRJ-0007")).toEqual(bandSeed("PRJ-0007"));
    for (const ref of ["PRJ-0001", "PRJ-0002", "X", "", "مشروع-1"]) {
      const s = bandSeed(ref);
      expect(s.x).toBeGreaterThanOrEqual(66); expect(s.x).toBeLessThan(93);
      expect(s.y).toBeGreaterThanOrEqual(-10); expect(s.y).toBeLessThan(45);
      expect(s.step).toBeGreaterThanOrEqual(2.2); expect(s.step).toBeLessThan(3.1);
    }
    expect(bandSeed("PRJ-0001")).not.toEqual(bandSeed("PRJ-0002"));
  });
});

describe("bandMonogram", () => {
  it("takes the first letters of the first two words, in any script", () => {
    expect(bandMonogram("Fictional Heritage Expo")).toBe("FH");
    expect(bandMonogram("  stand   design ")).toBe("SD");
    expect(bandMonogram("Atrium")).toBe("A");
    expect(bandMonogram("معرض التراث")).toBe("ما");
    expect(bandMonogram("- (2027) Fit-out")).toBe("2F");
  });
  it("is empty (so no tile is drawn) when the title has no letter or digit", () => {
    expect(bandMonogram("")).toBe("");
    expect(bandMonogram("---")).toBe("");
  });
});

describe("ProjectHeader", () => {
  it("draws decorative artwork and a mark that assistive technology skips, and keeps the controls the checks use", () => {
    const { container } = render(<ProjectHeader {...props} tabs={<nav aria-label="Project sections" />} />);
    const art = container.querySelector(".os-band-art");
    expect(art?.getAttribute("aria-hidden")).toBe("true");
    expect(art?.querySelector("img")).toBeNull();                       // no image, so nothing can be broken
    expect(screen.getByTestId("project-mark").textContent).toBe("FH");
    expect(screen.getByTestId("project-mark").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Fictional Heritage Expo");
    expect(screen.getByTestId("project-header").getAttribute("style")).toContain("--os-band-ax");
    expect(screen.getByTestId("project-team-link")).toBeTruthy();
    expect(screen.getByTestId("project-feedback-link")).toBeTruthy();
  });
  it("draws no mark for a title with nothing to show", () => {
    render(<ProjectHeader {...props} title="---" />);
    expect(screen.queryByTestId("project-mark")).toBeNull();
  });
  it("the phone Details control opens and closes the details with aria-expanded", () => {
    render(<ProjectHeader {...props} />);
    const toggle = screen.getByTestId("project-details-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("project-header").getAttribute("data-details")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("os-sig-projects.css guards", () => {
  const css = readFileSync(path.join(__dirname, "..", "..", "app", "os-sig-projects.css"), "utf8");
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
  it("every selector is scoped under .os-signature (or sits inside a keyframes block)", () => {
    const flat = rules.replace(/@keyframes[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "");
    const selectors = flat.replace(/@media[^{]*\{/g, "").split("}").map((b) => b.split("{")[0]!.trim()).filter(Boolean);
    expect(selectors.length).toBeGreaterThan(10);
    for (const sel of selectors) for (const part of sel.replace(/:is\([^)]*\)/g, "").split(",")) expect(part.trim(), part).toMatch(/\.os-signature/);
  });
  it("uses no remote or inline images and no text under 12px", () => {
    expect(rules).not.toMatch(/url\(/);
    for (const m of rules.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)) {
      const px = m[2] === "px" ? Number(m[1]) : Number(m[1]) * 16;
      expect(px, m[0]).toBeGreaterThanOrEqual(12);
    }
  });
  it("motion is switched off for reduced motion and the transform effects are only in no-preference blocks", () => {
    expect(rules).toContain("prefers-reduced-motion: reduce");
    expect(rules).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[^@]*os-band:hover/);
  });
});

describe("Projects directory search", () => {
  const page = readFileSync(path.join(__dirname, "..", "..", "app", "(app)", "projects", "page.tsx"), "utf8");
  it("shows a short hint that fits the box and keeps every searchable field in the accessible name", () => {
    expect(page).toContain('placeholder: "Search projects"');
    expect(page).toContain('label: "Search projects by name, reference or Project Manager"');
    expect(page).not.toContain('placeholder: "Search by name, reference or Project Manager"');
  });
});
