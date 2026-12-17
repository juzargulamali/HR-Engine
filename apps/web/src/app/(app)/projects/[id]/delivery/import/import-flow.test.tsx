// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ImportFlow } from "./import-flow";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const row = (n: number, label: string, status: string, issues: { field: string; message: string; kind?: string }[] = []) => ({ sheet: "Breakdown", row: n, kind: "line", key: null, label, status, baseStatus: "add", changes: [], issues, choices: [], released: false, proposes: false });
const preview = {
  ok: true, mode: "preview", rev: 4, summary: { add: 1, update: 0, unchanged: 1, attention: 3 },
  categories: { matches: 2, additions: 1, duplicates: 1, invalid: 1, protected: 1, needChoice: 0, proposed: 0 },
  warnings: [], fileRows: { deliverables: 0, breakdown: 5, examplesSkipped: 0 },
  rows: [
    row(2, "New script", "add"),
    row(3, "Repeat", "attention", [{ field: "Row", message: "This is the same line as row 2. Keep one row." }]),
    row(4, "Wall", "attention", [{ field: "Quantity", message: '"many" is not a quantity: use a number more than zero' }]),
    row(5, "Power box", "attention", [{ field: "Row", message: "Only the Project Manager can change this" }]),
  ],
};
const upload = () => {
  render(<ImportFlow projectId="p1" canManage={false} />);
  fireEvent.change(screen.getByLabelText("Excel file"), { target: { files: [new File(["x"], "plan.xlsx")] } });
  fireEvent.click(screen.getByRole("button", { name: /Check file and preview/ }));
};

describe("Import preview", () => {
  it("states what the file does in the words people ask about, and sorts every problem row as duplicate, invalid or protected", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(preview), { status: 200 })));
    upload();
    const cats = await screen.findByTestId("import-categories");
    const text = cats.textContent!;
    expect(text).toMatch(/2Matches: already in the plan/);
    expect(text).toMatch(/1Additions/);
    expect(text).toMatch(/1Duplicates/);
    expect(text).toMatch(/1Invalid cells/);
    expect(text).toMatch(/1Protected rows/);
    expect(screen.getByText(/Duplicate\./).closest("li")!.textContent).toMatch(/Breakdown, row 3, Row: This is the same line as row 2/);
    expect(screen.getByText(/Cannot use this cell\./).closest("li")!.textContent).toMatch(/Quantity/);
    expect(screen.getByText(/Protected: you cannot change this row\./).closest("li")!.textContent).toMatch(/Only the Project Manager can change this/);
    expect(within(screen.getByRole("button", { name: /Import 1 change/ }).parentElement!).getByRole("button", { name: /Import 1 change/ }).hasAttribute("disabled")).toBe(true);   // attention rows block the whole batch
    expect(screen.getByText(/Blank cells and missing rows never delete anything/)).toBeTruthy();
  });
  it("the help says which workbooks work, and that merged cells, colours and pictures are not read", () => {
    render(<ImportFlow projectId="p1" canManage />);
    expect(screen.getByText(/other layouts, merged cells, colours and pictures are not read/)).toBeTruthy();
  });
  it("a stale confirm says nothing was imported and offers to upload again", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...preview, summary: { add: 1, update: 0, unchanged: 0, attention: 0 }, rows: [row(2, "New script", "add")] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "The plan changed after this preview was prepared. Nothing was imported. Upload the workbook again.", code: "preview_stale" }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    upload();
    fireEvent.click(await screen.findByRole("button", { name: /Import 1 change/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Nothing was imported/));
    expect(screen.getByRole("button", { name: "Upload the workbook again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Import 1 change/ })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
