// File types allowed for Microsoft-managed files (Sales and Projects working files). Extension allow-list: the LAST extension decides, case-insensitive. Archives are NOT inspected:
// nothing here implies malware scanning. HR, identity, insurance, letters, receipts, reimbursements, logos and quotation assets stay on their existing Supabase paths.

export const MICROSOFT_FILE_TYPE_GROUPS = {
  video: ["mp4", "mov", "m4v", "avi", "mkv", "webm", "mxf", "wmv", "r3d", "braw"],
  audio: ["wav", "mp3", "aif", "aiff", "flac", "m4a", "aac"],
  images: ["jpg", "jpeg", "png", "webp", "gif", "tif", "tiff", "bmp", "heic", "exr", "hdr", "dng", "svg"],
  adobeDesign: ["psd", "psb", "ai", "indd", "eps", "xd", "aep", "aepx", "prproj", "fig", "sketch", "otf", "ttf", "mogrt", "aet", "prfpset", "zpr", "ztl"],
  animationShow: ["c4d", "blend", "max", "ma", "mb", "abc", "toe", "tox", "dfx", "lottie", "vdb", "vrscene"],
  unityUnreal: ["unitypackage", "unity", "prefab", "uproject", "uasset", "umap"],
  threeD: ["obj", "fbx", "glb", "gltf", "usd", "usda", "usdc", "usdz", "stl", "3ds", "dae", "ply"],
  cad: ["dwg", "dxf", "dwf", "rvt", "ifc", "skp", "step", "stp", "iges", "igs", "sldprt", "sldasm", "slddrw", "3dm"],
  documents: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pps", "ppsx", "key", "pages", "numbers", "odp", "rtf", "txt", "csv", "md", "vsdx"],
  archives: ["zip", "7z", "rar", "tar", "gz"],
} as const;

export const MICROSOFT_ALLOWED_EXTENSIONS: readonly string[] = Object.values(MICROSOFT_FILE_TYPE_GROUPS).flat();
export const MICROSOFT_REFUSED_EXTENSIONS: readonly string[] = ["exe", "msi", "dll", "com", "scr", "apk", "app", "dmg", "pkg", "iso", "bat", "cmd", "ps1", "sh", "vbs", "js", "jar", "py", "docm", "xlsm", "pptm", "dotm", "xltm", "html", "htm", "hta", "lnk", "reg"];

export const MAX_MICROSOFT_FILE_NAME_LENGTH = 200;
const allowed = new Set(MICROSOFT_ALLOWED_EXTENSIONS);
const refused = new Set(MICROSOFT_REFUSED_EXTENSIONS);

export type FileNameCheck = { ok: true; extension: string } | { ok: false; error: string };

export function validateMicrosoftFileName(name: string): FileNameCheck {
  if (typeof name !== "string" || name.length === 0) return { ok: false, error: "Enter a file name." };
  if (name.length > MAX_MICROSOFT_FILE_NAME_LENGTH) return { ok: false, error: `The file name is too long (the limit is ${MAX_MICROSOFT_FILE_NAME_LENGTH} characters). Shorten it and try again.` };
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return { ok: false, error: "The file name contains a hidden control character. Rename the file and try again." };
  if (/[/\\]/.test(name)) return { ok: false, error: "The file name cannot contain a slash or backslash." };
  if (/["*:<>?|]/.test(name)) return { ok: false, error: 'The file name cannot contain any of these characters: " * : < > ? / \\ |' };
  if (/[. ]$/.test(name)) return { ok: false, error: "The file name cannot end with a dot or a space." };
  if (/^ /.test(name)) return { ok: false, error: "The file name cannot start with a space." };
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { ok: false, error: dot === 0 ? "The file name needs a name before the dot." : "The file name needs a file type at the end, for example .pdf." };
  const ext = name.slice(dot + 1).toLowerCase();                                            // the LAST extension decides: "a.pdf.exe" is an exe, "a.exe.pdf" is a pdf
  if (refused.has(ext)) return { ok: false, error: `Files of type .${ext} are not allowed here.` };
  if (!allowed.has(ext)) return { ok: false, error: `The file type .${ext} is not on the allowed list. Ask the owner to add this type.` };
  return { ok: true, extension: ext };
}

/** "name.ext" -> "name (2).ext", then (3) ... until the name is free (case-insensitive). An existing " (n)" suffix is counted up, not nested. */
export function suggestAlternativeName(name: string, existingNames: Iterable<string>): string {
  const taken = new Set([...existingNames].map((n) => n.toLowerCase()));
  const dot = name.lastIndexOf(".");
  const stem0 = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const m = /^(.*) \((\d+)\)$/.exec(stem0);
  const stem = m ? m[1]! : stem0;
  let n = m ? Number(m[2]) + 1 : 2;
  if (n < 2) n = 2;
  for (;;) {
    const cand = `${stem} (${n})${ext}`;
    if (!taken.has(cand.toLowerCase())) return cand;
    n += 1;
  }
}
