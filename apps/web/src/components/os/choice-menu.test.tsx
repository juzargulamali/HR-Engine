/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }) }));

import { OsChoiceMenu, UNCONFIRMED_MESSAGE } from "./choice-menu";

const choices = [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }];
beforeEach(() => refresh.mockClear());
afterEach(() => cleanup());

async function choose(onSave: (n: string) => Promise<{ error: string | null }>) {
  render(<OsChoiceMenu label="Stage" value="a" choices={choices} onSave={onSave} />);
  fireEvent.click(screen.getByRole("button", { name: /Stage: Alpha/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Beta/ }));
}

describe("OsChoiceMenu save outcomes", () => {
  it("success: saves the chosen value, clears pending, shows no message, does not refresh", async () => {
    const onSave = vi.fn().mockResolvedValue({ error: null });
    await choose(onSave);
    await waitFor(() => expect(screen.getByRole("button", { name: /Stage: Alpha/ }).getAttribute("aria-busy")).toBe("false"));
    expect(onSave).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("known rejection: shows the server's reason as is and clears pending", async () => {
    await choose(vi.fn().mockResolvedValue({ error: "Only the owner can change the stage." }));
    expect((await screen.findByRole("alert")).textContent).toBe("Only the owner can change the stage.");
    expect(screen.getByRole("button", { name: /Stage: Alpha/ }).getAttribute("aria-busy")).toBe("false");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("thrown or lost response: says the outcome is unconfirmed, never claims the old value is kept, refreshes once, never retries", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("network"));
    await choose(onSave);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("We couldn’t confirm the change. Refresh to check the current value before trying again.");
    expect(UNCONFIRMED_MESSAGE).toBe(alert.textContent);
    expect(alert.textContent).not.toMatch(/kept|old value/i);
    expect(screen.getByRole("button", { name: /Stage: Alpha/ }).getAttribute("aria-busy")).toBe("false");
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
