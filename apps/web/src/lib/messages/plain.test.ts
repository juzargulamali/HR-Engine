import { describe, expect, it } from "vitest";
import { FALLBACK, NOT_ALLOWED, plainMessage, UNCONFIRMED } from "./plain";

describe("plainMessage", () => {
  it("keeps a sentence written for people", () => {
    expect(plainMessage("Add an expense before submitting.")).toBe("Add an expense before submitting.");
  });
  it("words the known database refusals for the screen", () => {
    expect(plainMessage("You are already clocked in. Clock out first.")).toBe("You’re already clocked in.");
    expect(plainMessage("This request can no longer be cancelled (status: approved)")).toBe("This request can no longer be cancelled. Reload to see where it stands.");
    expect(plainMessage("This claim is no longer a draft (status: cancelled), so it cannot be submitted again.")).toBe("This claim is no longer a draft. Reload to see where it stands.");
  });
  it.each([
    'relation "x" does not exist',
    "new row violates check constraint \"reimbursement_claims_status_check\"",
    "TypeError: Cannot read properties of undefined",
    "PGRST202",
    "boom",
    "Row 3f2b8a1c-9d4e-4b6a-8c1d-2e5f7a9b0c11 is missing",
    "employee_id is required",
  ])("never shows technical text: %s", (raw) => {
    expect(plainMessage(raw, "Could not save.")).toBe("Could not save.");
  });
  it.each([
    "canceling statement due to statement timeout",
    "deadlock detected",
    "could not serialize access due to concurrent update",
    "value too long for type character varying(50)",
    "numeric field overflow",
    "JWT expired",
    "Invalid Refresh Token: Already Used",
    "Request timed out",
    "Internal Server Error",
  ])("replaces an engine or service message written in words: %s", (raw) => {
    expect(plainMessage(raw, "Could not save.")).toBe("Could not save.");
  });
  it("never claims success when the answer was lost", () => {
    for (const raw of ["fetch failed", "socket hang up", "TimeoutError: signal timed out", "502 Bad Gateway"]) expect(plainMessage(raw)).toBe(UNCONFIRMED);
  });
  it("says permission in plain words and copes with nothing", () => {
    expect(plainMessage("permission denied for table employees")).toBe(NOT_ALLOWED);
    expect(plainMessage(undefined)).toBe(FALLBACK);
    expect(plainMessage("  ", "Try again.")).toBe("Try again.");
  });
});
