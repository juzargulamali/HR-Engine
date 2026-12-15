// Shared helpers for every Signature evidence capture (walkthrough, states, QA). They use the REAL activation toggle (data-testid "tracker-toggle-<key>"),
// never "the first button with aria-expanded" (that was the Tracker information popover).
export const toggleOf = (p, key) => (key ? p.getByTestId(`tracker-toggle-${key}`) : p.locator("[data-testid^=tracker-toggle-]").first());
const must = (c, m) => { if (!c) throw new Error(m); };
export async function keyOf(p, key) { const id = await toggleOf(p, key).getAttribute("data-testid"); return id.replace("tracker-toggle-", ""); }
/** Opens one activation and PROVES it: toggle aria-expanded=true, row data-open=true, its panel visible with real requirement content, information popover closed. */
export async function expandActivation(p, key = null) {
  const k = await keyOf(p, key); const toggle = toggleOf(p, k); const row = p.getByTestId(`dp-activation-${k}`); const panel = p.locator(`#dp-panel-${k}`);
  await p.mouse.move(2, 2); // keep the pointer off the help icon, which opens its popover on hover
  await toggle.scrollIntoViewIfNeeded(); await toggle.click(); await p.waitForTimeout(500); await p.mouse.move(2, 2); await p.waitForTimeout(300);
  must((await toggle.getAttribute("aria-expanded")) === "true", `${k}: the toggle is not aria-expanded=true`);
  must((await row.getAttribute("data-open")) === "true", `${k}: the row is not data-open=true`);
  must(await panel.isVisible(), `${k}: the detail panel is not visible`);
  const text = (await panel.innerText()).replace(/\s+/g, " ").trim();
  must(text.length > 60 && /L\d{4}|requirement|Requirement|Add requirements|Nothing/.test(text), `${k}: the detail panel has no requirement content (${text.slice(0, 80)})`);
  must((await p.getByTestId("info-hint-popover").count()) === 0, `${k}: the information popover is open`);
  return { key: k, toggle, row, panel, text };
}
/** Scrolls through the opened panel's content (page scroll in steps until its bottom is in view), then returns. */
export async function scrollThrough(p, panel) {
  const box = await panel.boundingBox(); const vh = p.viewportSize().height; let steps = 0;
  await panel.evaluate((e) => e.scrollIntoView({ block: "start" })); await p.waitForTimeout(250);
  while (steps < 12) { const b = await panel.boundingBox(); if (b.y + b.height <= vh - 64) break; await p.mouse.wheel(0, Math.round(vh * 0.6)); await p.waitForTimeout(350); steps++; }
  const b = await panel.boundingBox(); must(b.y + b.height <= vh + 1, "the end of the requirements never came into view"); return steps;
}
export async function collapseActivation(p, k) {
  const toggle = toggleOf(p, k); await toggle.scrollIntoViewIfNeeded(); await toggle.click(); await p.waitForTimeout(400);
  must((await toggle.getAttribute("aria-expanded")) === "false" && (await p.getByTestId(`dp-activation-${k}`).getAttribute("data-open")) === "false", `${k}: did not close`);
  must(!(await p.locator(`#dp-panel-${k}`).isVisible()), `${k}: the panel is still visible after closing`);
}
