import { describe, expect, it } from "vitest";
import { matchEntryName, parseEntryDate, parseEntryLanguage, parseEntryQty, parseEntrySection, parseEntrySupply, parsePaste, validateEntryCell } from "./entry-rules";

const people = [{ id: "u1", name: "Amal Hassan" }, { id: "u2", name: "Amal Khan" }, { id: "u3", name: "Bilal Noor" }];
describe("entry rules (one set for Sheet, paste and Excel)", () => {
  it("dates: ISO or day-first, real calendar dates only, blank leaves as is", () => {
    expect(parseEntryDate("2027-06-01")).toEqual({ ok: true, value: "2027-06-01" });
    expect(parseEntryDate("1/6/2027")).toEqual({ ok: true, value: "2027-06-01" });
    expect(parseEntryDate("  ")).toEqual({ ok: true, value: undefined });
    expect(parseEntryDate("31/2/2027").ok).toBe(false);
    expect(parseEntryDate("soon").ok).toBe(false);
  });
  it("quantity: positive, at most three decimals, commas allowed, refuses zero and words", () => {
    expect(parseEntryQty("1,200")).toEqual({ ok: true, value: 1200 });
    expect(parseEntryQty("0").ok).toBe(false);
    expect(parseEntryQty("2.5555").ok).toBe(false);
    expect(parseEntryQty("two").ok).toBe(false);
    expect(parseEntryQty("")).toEqual({ ok: true, value: undefined });
  });
  it("section, supply and language accept the team's words and refuse the rest", () => {
    expect(parseEntrySection("Site work")).toEqual({ ok: true, value: "site" });
    expect(parseEntrySection("Engineering & integration")).toEqual({ ok: true, value: "engineering" });
    expect(parseEntrySection("fabrication")).toEqual({ ok: true, value: "hardware" });
    expect(parseEntrySection("plumbing").ok).toBe(false);
    expect(parseEntrySupply("Client supplied")).toEqual({ ok: true, value: "client" });
    expect(parseEntrySupply("rental")).toEqual({ ok: true, value: "rent" });
    expect(parseEntrySupply("free").ok).toBe(false);
    expect(parseEntryLanguage("Arabic")).toEqual({ ok: true, value: "ar" });
    expect(parseEntryLanguage("EN")).toEqual({ ok: true, value: "en" });
    expect(parseEntryLanguage("fr").ok).toBe(false);
  });
  it("names: one exact match matches; several or none is refused, never guessed", () => {
    expect(matchEntryName("bilal noor", people, "person")).toEqual({ ok: true, value: "u3" });
    expect(matchEntryName("Bilal", people, "person")).toEqual({ ok: true, value: "u3" });
    expect(matchEntryName("Amal", people, "person").ok).toBe(false);
    expect(matchEntryName("Zed", people, "person").ok).toBe(false);
    expect(validateEntryCell("assignee", "", { people })).toEqual({ ok: true, value: undefined });
  });
  it("text limits mirror the database", () => {
    expect(validateEntryCell("description", "x".repeat(301)).ok).toBe(false);
    expect(validateEntryCell("description", "x".repeat(300)).ok).toBe(true);
    expect(validateEntryCell("zone", "z".repeat(121)).ok).toBe(false);
  });
  it("paste: tabs, quoted cells with tabs and newlines, trailing blank rows dropped, bounded", () => {
    const { rows } = parsePaste('Hardware\tLED panel\t4\r\nContent\t"Intro\tvideo"\t\r\n\r\n');
    expect(rows).toEqual([["Hardware", "LED panel", "4"], ["Content", "Intro\tvideo", ""]]);
    expect(parsePaste("a\n".repeat(250)).truncated).toBe(true);
    expect(parsePaste("").rows).toEqual([]);
  });
});
