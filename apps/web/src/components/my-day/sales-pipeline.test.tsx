/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SalesPipeline } from "./sales-pipeline";

const data = (over: Record<string, unknown> = {}) => ({
  status: "ok" as const,
  data: { pipeline: [{ stage: "new", label: "New", count: 2 }], overdue: 1, dueToday: 3, noFirstResponse: 0, opportunityCount: 2, attention: [], ...over },
});

describe("My Day sales card follow-up links", () => {
  it("'N due today' links to the Follow-ups Today view, 'overdue' to the whole list", () => {
    const html = renderToStaticMarkup(<SalesPipeline result={data() as never} />);
    expect(html).toMatch(/href="\/sales\/follow-ups\?view=today"[^>]*>(<[^>]+>)*3 due today/);
    expect(html).toMatch(/href="\/sales\/follow-ups"[^>]*>.*?1 follow-up overdue/);
  });
});

describe("My Day sales card: awaiting a first response", () => {
  it("opens the list with the count's own scope: mine, open, awaiting, every company", () => {
    const html = renderToStaticMarkup(<SalesPipeline result={data({ noFirstResponse: 2 }) as never} />);
    expect(html).toContain('href="/sales/opportunities?company=all&amp;owner=me&amp;status=open&amp;need=no_first_response"');
  });
});
