// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AppSegmentError from "./error";

afterEach(cleanup);
describe("segment error screen", () => {
  it("a script from a replaced build is 'a new version is ready' with a Refresh, not a fault", () => {
    const e = Object.assign(new Error("Failed to load chunk /_next/static/chunks/x.js from module 1"), { name: "ChunkLoadError" });
    render(<AppSegmentError error={e} reset={() => undefined} />);
    expect(screen.getByTestId("outdated-page").textContent).toMatch(/new version/i);
    expect(screen.getByRole("button", { name: /refresh/i })).toBeTruthy();
    expect(screen.queryByText(/couldn.t load/i)).toBeNull();
  });
  it("any other error keeps the existing message and Try again", () => {
    render(<AppSegmentError error={new Error("boom")} reset={() => undefined} />);
    expect(screen.getByText(/couldn.t load/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });
});
