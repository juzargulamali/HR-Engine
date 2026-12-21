import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isOsPreviewEnabled } from "./_lib/gate";
import { PreviewShell } from "./_components/shell";
import "./os-preview.css";

const PREVIEW_METADATA: Metadata = {
  title: "ENGINIOUS OS design preview",
  description: "Design preview with fictional sample data. Not a live system.",
  robots: { index: false, follow: false, nocache: true },
};

// The page is refused by notFound() below, but the root loading boundary has already sent the response head (status 200), and static
// metadata is emitted regardless of that refusal. When the preview is closed, say nothing about it: not its name, not its description.
export function generateMetadata(): Metadata {
  return isOsPreviewEnabled(process.env) ? PREVIEW_METADATA : { robots: { index: false, follow: false, nocache: true } };
}

export default function OsPreviewLayout({ children }: { children: React.ReactNode }) {
  // Fail closed: hidden in Production (and in any production build that has not opted in).
  if (!isOsPreviewEnabled(process.env)) notFound();
  return <PreviewShell>{children}</PreviewShell>;
}
