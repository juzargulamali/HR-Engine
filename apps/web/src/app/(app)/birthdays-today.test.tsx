// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BirthdaysToday } from "./birthdays-today";

describe("BirthdaysToday", () => {
  it("renders nothing when nobody is celebrating", () => {
    const { container } = render(<BirthdaysToday notices={[]} />);
    expect(container.innerHTML).toBe("");
  });
  it("shows names, and a region label only when given, with no link and no date", () => {
    render(<BirthdaysToday notices={[{ name: "Ana Test", regionLabel: "UAE" }, { name: "Bo Test", regionLabel: null }]} />);
    const box = screen.getByTestId("birthdays-today");
    expect(box.textContent).toContain("Birthdays today");
    expect(box.textContent).toContain("Ana Test (UAE)");
    expect(box.textContent).toContain("Bo Test");
    expect(box.querySelector("a")).toBeNull();
    expect(box.textContent).not.toMatch(/\d{4}|age|born/i);
  });

  it("says it could not load when the read failed, instead of showing nothing", () => {
    render(<BirthdaysToday notices={[]} failed />);
    expect(screen.getByText("Could not load birthdays today.")).toBeTruthy();
  });
});
