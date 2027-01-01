import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/actions/projectFileGovernance", () => ({ getSiteFileChoices: vi.fn(), selectSiteFiles: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { SiteFilesPanel } from "./site-files";

describe("Files for site-only crew (closed state)", () => {
  it("offers one button that names what it is for, collapsed by default, with no file list drawn before the manager opens it", () => {
    const out = renderToStaticMarkup(<SiteFilesPanel projectId="p" activityId="a" people={[{ userId: "u", name: "Fictional Bo" }]} finished={false} />);
    expect(out).toContain("Files for site-only"); expect(out).toContain('aria-expanded="false"'); expect(out).not.toContain("Fictional Bo");
  });
});
