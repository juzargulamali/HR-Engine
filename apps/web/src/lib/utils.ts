import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The Signature text-size tokens (see globals.css) are font sizes; without this tailwind-merge reads `text-os-ui` as a colour and drops it next to `text-muted-foreground`.
const twMerge = extendTailwindMerge({ extend: { classGroups: { "font-size": [{ text: ["os-fine", "os-ui-sm", "os-ui", "os-body", "os-display"] }] } } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
