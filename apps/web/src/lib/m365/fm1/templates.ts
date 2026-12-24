// Folder templates (FM1). Pure: names only. Sections are made once at PM acceptance; activation folders only from a CONFIRMED activation's real lines and applicable languages.
import { creativeStageOf } from "@/lib/projects/delivery-plan/creative";

export const PROJECT_SECTIONS = ["00 Brief", "01 Handover", "02 Cleared inputs", "03 Design", "04 Brand", "05 Engineering", "06 Equipment", "07 Installation", "08 Approvals", "09 Final delivery", "10 Completion"] as const;
export const ACTIVATIONS_FOLDER = "Activations";
export const LANGUAGE_FOLDERS = { en: "EN", ar: "AR" } as const;
type Lang = "en" | "ar";

export type ActivationLine = { section: string; description: string };
export type ActivationPlan = { name: string; children: { name: string; children: string[] }[] };

const ORDER = ["Brief", "Inputs", "Moodboard", "Storyboard", "Graphics", "3D", "Software", "Hardware", "Engineering", "Drafts", "Feedback", "Tests", "Approved masters", "Installation"] as const;
/** Folders whose content is language-specific. Brief, inputs, hardware, engineering, software and installation are not. */
const LANGUAGE_TAGGED = new Set(["Moodboard", "Storyboard", "Graphics", "3D", "Drafts", "Feedback", "Tests", "Approved masters"]);
const STAGE_FOLDER: Record<string, string> = { Moodboard: "Moodboard", Storyboard: "Storyboard", "First draft": "Drafts", Revisions: "Drafts", Review: "Feedback", "Device test": "Tests", "Final file": "Approved masters" };

/** `NN <safe title>`: the number is the creation-time ordinal recorded with the folder (never recomputed, so a reorder or rename later never renames it). */
export function activationFolderName(ordinal: number, title: string): string {
  const safe = String(title ?? "").replace(/[/\\:*?"<>|#%]/g, "").replace(/\s+/g, " ").trim().slice(0, 60).replace(/[.\s]+$/g, "").trim() || "Activation";
  return `${String(Math.max(1, Math.floor(ordinal))).padStart(2, "0")} ${safe}`;
}

export function activationPlan(a: { ordinal: number; title: string; lines: ActivationLine[]; languages: readonly Lang[] }): ActivationPlan {
  const want = new Set<string>();
  for (const l of a.lines) {
    switch (l.section) {
      case "content": {
        want.add("Brief"); want.add("Inputs");
        const stage = creativeStageOf(l.description); if (stage) want.add(STAGE_FOLDER[stage]!);
        if (/\b3d\b/i.test(l.description)) want.add("3D");
        if (/graphic|artwork|image/i.test(l.description)) want.add("Graphics");
        break;
      }
      case "apps": case "programming": want.add("Software"); want.add("Drafts"); want.add("Tests"); break;
      case "hardware": want.add("Hardware"); break;
      case "engineering": want.add("Engineering"); break;
      case "site": case "installation": want.add("Installation"); break;
      case "testing": want.add("Tests"); break;
    }
  }
  const langs: string[] = (["en", "ar"] as const).filter((l) => a.languages.includes(l)).map((l) => LANGUAGE_FOLDERS[l]);
  return { name: activationFolderName(a.ordinal, a.title), children: ORDER.filter((n) => want.has(n)).map((name) => ({ name, children: LANGUAGE_TAGGED.has(name) ? [...langs] : [] })) };
}
