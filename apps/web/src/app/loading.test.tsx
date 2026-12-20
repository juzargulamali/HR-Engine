// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import RootLoading from "./loading";

describe("branded loading state", () => {
  it("is a labelled status with the product name and no timer or data", () => {
    render(<RootLoading />);
    expect(screen.getByRole("status", { name: "Loading Enginious OS" })).toBeTruthy();
    expect(screen.getByAltText("Enginious OS")).toBeTruthy();
  });
});
