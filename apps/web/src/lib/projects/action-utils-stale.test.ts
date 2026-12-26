import { describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("server-only", () => ({}));
import { staleMessage } from "./action-utils";

const db = (version: number) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { version } }) }) }) }) }) as never;
describe("staleMessage (PROJ-06)", () => {
  it("says nothing was saved and what to do, when the record moved on", async () => {
    const m = await staleMessage(db(5), "task", "t1", 4);
    expect(m).toMatch(/changed by someone else\. Nothing was saved\. Reload the page/);
  });
  it("has no objection when the versions agree", async () => { expect(await staleMessage(db(4), "task", "t1", 4)).toBeNull(); });
});
