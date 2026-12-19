// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", redirect: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
import { CommercialPanel } from "./commercial-panel";
import { FilesPanel } from "./files-panel";
import { ProposalsPanel } from "./proposals-panel";
import { QuotationsPanel } from "./quotations-panel";

afterEach(cleanup);
// A person who may not read this enquiry's commercial detail: its records can exist, so every commercial panel says "Restricted", never "none yet" and never "could not load".
const view = { opp: { id: "o", commercial_visible: false }, detail: { files: [], proposals: [], approvals: [], zoho: null, item: { availability: "unverified" } }, failed: new Set(), ctx: {}, ownerName: "Sara (fictional)" } as never;

describe("a restricted enquiry shows Restricted in every commercial panel", () => {
  it("files, proposals, estimates", async () => {
    render(<><FilesPanel view={view} />{await ProposalsPanel({ view })}{await QuotationsPanel({ view })}</>);
    expect(screen.getAllByText(/^Restricted\./)).toHaveLength(3);
    expect(screen.queryByText(/No files or links yet/)).toBeNull();
  });
  it("approval and payment records inside the Commercial tab", () => {
    render(<CommercialPanel view={view} />);
    expect(screen.getAllByText(/^Restricted\./)).toHaveLength(2);
  });
  it("the text names no person", () => {
    render(<FilesPanel view={view} />);
    expect(document.body.textContent).not.toMatch(/Juzar|Rafi/);
  });
});
