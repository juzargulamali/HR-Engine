import { describe, expect, it } from "vitest";
import { audienceFingerprint, gapSentence, incompleteSentence, readAudiences, toReading } from "./access";
import type { PermissionsView } from "../types";

// SIMULATED views only (no Microsoft call). The live adapter marks every view complete:false, which these cases show can never produce evidence.
const view = (o: Partial<PermissionsView> = {}): PermissionsView => ({ readable: true, complete: true, entries: [{ kind: "group", id: "g1", roles: ["write", "read"] }], ...o } as PermissionsView);
describe("access evidence readings", () => {
  it("a complete, nameable list is complete evidence with a fingerprint that ignores order and inheritance origin", () => {
    const a = toReading("container", "f1", view({ entries: [{ kind: "group", id: "g1", roles: ["read", "write"] }, { kind: "user", id: "u1", roles: ["read"] }] } as never));
    const b = toReading("container", "f1", view({ entries: [{ kind: "user", id: "u1", roles: ["read"] }, { kind: "group", id: "g1", roles: ["write", "read"] }] } as never));
    expect(a.complete).toBe(true); expect(a.audience_fp).toMatch(/^[0-9a-f]{64}$/); expect(a.audience_fp).toBe(b.audience_fp);
    expect(audienceFingerprint(view())).not.toBe(audienceFingerprint(view({ entries: [{ kind: "group", id: "g2", roles: ["read", "write"] }] } as never)));   // one different writer is a different audience
  });
  it("live-style complete:false, unreadable, a nameless entry or inheritance from two folders is never evidence", () => {
    for (const v of [view({ complete: false }), view({ readable: false }), null, view({ entries: [{ kind: "unknown", id: null, roles: ["write"] }] } as never), view({ entries: [{ kind: "group", id: "a", roles: ["read"], inheritedFromId: "p1" }, { kind: "group", id: "b", roles: ["read"], inheritedFromId: "p2" }] } as never)]) {
      const r = toReading("sales_root", "f", v as never); expect(r.complete).toBe(false); expect(r.audience_fp).toBeNull();
    }
    expect(incompleteSentence([toReading("sales_root", "f", view({ complete: false }))])).toMatch(/only part of the access list/); expect(incompleteSentence([toReading("sales_root", "f", view())])).toBeNull();
  });
  it("readAudiences never throws and never guesses: a failed or missing read is an incomplete reading", async () => {
    const port = { permissionsView: async (id: string) => { if (id === "bad") throw new Error("down"); return view(); } } as never;
    const { readings } = await readAudiences(port, [{ role: "container", id: "ok" }, { role: "sales_root", id: "bad" }]);
    expect(readings.map((r) => r.complete)).toEqual([true, false]);
    expect((await readAudiences({} as never, [{ role: "container", id: "x" }])).readings[0]!.complete).toBe(false);
  });
  it("the gap sentence names the folder and the cause in plain words and says nothing was granted", () => {
    const t = gapSentence([{ role: "sales_root", code: "audience_not_approved" }]);
    expect(t).toMatch(/Sales folder/); expect(t).toMatch(/more or different people/); expect(t).toMatch(/Nothing was changed or granted/);
  });
});
