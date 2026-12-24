// Requirement templates for FM2 (pure, no database). Seeding inserts only the keys that are missing (fm2_item_seed: on conflict do nothing), so a change here never removes, renames
// or overwrites an existing item, its evidence or a manual edit. A key dropped from a template simply stops being seeded; the existing row stays and is shown as retired.
// Several files in one category are several items with distinct labels (one file per slot). "Collect from client email / WhatsApp" items are only reminders: nothing here reads those services.
import type { Fm2Language, Fm2Scope } from "./types";

export type Fm2Backing = "crm_request" | "trk_input" | "template";
export type TemplateItem = { templateKey: string; category: string; label: string; stage: "collect" | "design" | "review" | "delivery" | "completion"; language: Fm2Language | null; backing: Fm2Backing; activationItemId: string | null; awaitingClient?: boolean; nextAction?: string };

export const FM2_CATEGORIES = ["brief", "stand_design", "reference_image", "reference_video", "boq", "brand_asset", "editable_source", "technical_file", "approval", "final_export", "install_evidence", "completion_evidence", "marketing_review", "other"] as const;
export type Fm2Category = (typeof FM2_CATEGORIES)[number];
export const CATEGORY_LABELS: Record<Fm2Category, string> = {
  brief: "Brief", stand_design: "Stand design", reference_image: "Reference image", reference_video: "Reference video", boq: "Bill of quantities", brand_asset: "Brand asset", editable_source: "Editable source",
  technical_file: "Technical file", approval: "Approval", final_export: "Final export", install_evidence: "Installation evidence", completion_evidence: "Completion evidence", marketing_review: "Marketing review", other: "Other",
};
const COLLECT_NOTE = "Collect from the client's email or WhatsApp and attach it here";

export const templateItemKey = (i: Pick<TemplateItem, "category" | "label" | "language" | "activationItemId">): string =>
  [i.activationItemId ?? "-", i.language ?? "-", i.category, i.label.trim().toLowerCase()].join("|");

/** Sales enquiry: what the client is expected to send. Client-supplied items start as "awaiting client". */
export function enquiryTemplate(): TemplateItem[] {
  const c = (category: Fm2Category, label: string, extra: Partial<TemplateItem> = {}): TemplateItem => ({ templateKey: `enq.${category}.${label.toLowerCase().replace(/\W+/g, "_")}`, category, label, stage: "collect", language: null, backing: "crm_request", activationItemId: null, awaitingClient: true, nextAction: COLLECT_NOTE, ...extra });
  return [
    c("brief", "Client brief"), c("stand_design", "Stand design from the client"), c("reference_image", "Reference images"), c("reference_video", "Reference video"),
    c("boq", "Bill of quantities"), c("brand_asset", "Brand assets (logo and guidelines)"), c("technical_file", "Technical drawings"),
  ];
}

/** Project level: documentation every project owes at the end. */
export function projectTemplate(): TemplateItem[] {
  const p = (category: Fm2Category, label: string, stage: TemplateItem["stage"], extra: Partial<TemplateItem> = {}): TemplateItem => ({ templateKey: `prj.${category}.${label.toLowerCase().replace(/\W+/g, "_")}`, category, label, stage, language: null, backing: "template", activationItemId: null, ...extra });
  return [p("final_export", "Final delivery files", "delivery"), p("install_evidence", "Installation photos", "delivery"), p("completion_evidence", "Signed completion record", "completion")];
}

const SECTION_ITEMS: Record<string, { category: Fm2Category; label: string; stage: TemplateItem["stage"]; perLanguage?: boolean }[]> = {
  content: [
    { category: "editable_source", label: "Editable source", stage: "design", perLanguage: true },
    { category: "approval", label: "Client approval", stage: "review", perLanguage: true },
    { category: "final_export", label: "Final export", stage: "delivery", perLanguage: true },
  ],
  programming: [{ category: "technical_file", label: "Build and test notes", stage: "design" }, { category: "final_export", label: "Final build", stage: "delivery" }],
  apps: [{ category: "technical_file", label: "Build and test notes", stage: "design" }, { category: "final_export", label: "Final build", stage: "delivery" }],
  hardware: [{ category: "technical_file", label: "Hardware specification", stage: "design" }],
  engineering: [{ category: "technical_file", label: "Engineering drawings", stage: "design" }, { category: "approval", label: "Drawing approval", stage: "review" }],
  site: [{ category: "install_evidence", label: "Installation evidence", stage: "delivery" }],
  installation: [{ category: "install_evidence", label: "Installation evidence", stage: "delivery" }],
  testing: [{ category: "completion_evidence", label: "Test sign-off", stage: "completion" }],
};

/** Items for one confirmed activation. Only sections the activation really has produce items; per-language items exist only for languages that apply. */
export function activationTemplate(input: { activationItemId: string; sections: readonly string[]; languages: readonly Fm2Language[] }): TemplateItem[] {
  const langs: Fm2Language[] = (["en", "ar"] as const).filter((l) => input.languages.includes(l));
  const out: TemplateItem[] = [];
  const seen = new Set<string>();
  for (const section of input.sections) {
    for (const t of SECTION_ITEMS[section] ?? []) {
      const variants: (Fm2Language | null)[] = t.perLanguage && langs.length > 0 ? langs : [null];
      for (const language of variants) {
        const item: TemplateItem = { templateKey: `act.${section}.${t.category}.${t.label.toLowerCase().replace(/\W+/g, "_")}`, category: t.category, label: t.label, stage: t.stage, language, backing: "template", activationItemId: input.activationItemId };
        const k = templateItemKey(item);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
    }
  }
  return out;
}

export function seedPayload(scope: Fm2Scope, activations: { itemId: string; sections: readonly string[]; languages: readonly Fm2Language[] }[] = []): TemplateItem[] {
  if (scope === "enquiry") return enquiryTemplate();
  return [...projectTemplate(), ...activations.flatMap((a) => activationTemplate({ activationItemId: a.itemId, sections: a.sections, languages: a.languages }))];
}
