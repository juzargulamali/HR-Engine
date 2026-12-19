import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fteSignature } from "./fteSignature";

const md5 = (t: string) => createHash("md5").update(t).digest("hex");

describe("fteSignature (TS twin of lbc_fte_signature; the real-database parity test is in packages/rls-tests)", () => {
  it("no contract rows hashes the empty string (SQL: coalesce(string_agg(...), ''))", () => {
    expect(fteSignature([])).toBe("d41d8cd98f00b204e9800998ecf8427e");
  });
  it("is the md5 of the 'start_date:fte(4dp)' list joined by '|', ordered by start date then id, however the rows arrive", () => {
    const rows = [
      { id: "b", start_date: "2025-01-01", fte_fraction: 0.5 },
      { id: "a", start_date: "2024-03-01", fte_fraction: "1.000" },
    ];
    expect(fteSignature(rows)).toBe(md5("2024-03-01:1.0000|2025-01-01:0.5000"));
    expect(fteSignature([...rows].reverse())).toBe(fteSignature(rows));
  });
  it("same start date: ordered by id; formats 0.8 as 0.8000 and 1 as 1.0000", () => {
    const rows = [
      { id: "00000000-0000-0000-0000-0000000000b2", start_date: "2025-01-01", fte_fraction: 1 },
      { id: "00000000-0000-0000-0000-0000000000a1", start_date: "2025-01-01", fte_fraction: 0.8 },
    ];
    expect(fteSignature(rows)).toBe(md5("2025-01-01:0.8000|2025-01-01:1.0000"));
  });
  it("a changed fraction, start date or an added contract changes the signature", () => {
    const base = [{ id: "a", start_date: "2024-03-01", fte_fraction: 1 }];
    const sig = fteSignature(base);
    expect(fteSignature([{ ...base[0]!, fte_fraction: 0.9 }])).not.toBe(sig);
    expect(fteSignature([{ ...base[0]!, start_date: "2024-03-02" }])).not.toBe(sig);
    expect(fteSignature([...base, { id: "b", start_date: "2025-01-01", fte_fraction: 1 }])).not.toBe(sig);
  });
});
