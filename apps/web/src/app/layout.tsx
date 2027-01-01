import type { Metadata, Viewport } from "next";
import { Inter, Manrope, Sora, Space_Grotesk } from "next/font/google";
import { cn } from "@/lib/utils";
import "./globals.css";
import "./os-design.css";
import "./os-signature.css";
import "./os-sig-my-day.css";
import "./os-sig-projects.css";
import "./os-sig-sales-chat.css";
import "./os-sig-modules.css";
import "./os-studio.css";
import { PWA_NAME, PWA_THEME_COLOR } from "@/lib/pwa/config";

const manrope = Manrope({ subsets: ["latin"], variable: "--font-manrope" });
const sora = Sora({ subsets: ["latin"], variable: "--font-sora" });
// The signed-in shell's faces (the approved design). Self-hosted by the build; nothing is fetched from another service at runtime, and pages outside the shell do not preload them.
const inter = Inter({ subsets: ["latin", "latin-ext"], variable: "--font-inter", preload: false });
const space = Space_Grotesk({ subsets: ["latin", "latin-ext"], variable: "--font-space", preload: false });

import { FIGURES_KEY } from "@/lib/payroll/figures-key";

export const metadata: Metadata = {
  title: { default: "ENGINIOUS OS", template: "%s · ENGINIOUS OS" },
  description: "ENGINIOUS OS — Enginious's internal operations platform: people, attendance, leave and Sales & CRM.",
  // The installable app (manifest at /manifest.webmanifest, built by app/manifest.ts). The launcher label is "Enginious OS"; installing stays optional.
  applicationName: PWA_NAME,
  appleWebApp: { capable: true, title: PWA_NAME, statusBarStyle: "black" },
};

export const viewport: Viewport = { themeColor: PWA_THEME_COLOR };

// Runs before paint, straight from the server-rendered <head> — the only
// way to apply a stored light-mode choice without a dark-then-light flash
// on load. Dark needs no script: it's already globals.css's default.
const THEME_INIT_SCRIPT = `
try {
  if (window.localStorage.getItem("theme") === "light") {
    document.documentElement.setAttribute("data-theme", "light");
  }
} catch (e) {}
try {
  if (window.sessionStorage.getItem("${FIGURES_KEY}") === "1") document.documentElement.setAttribute("data-figures-hidden", "");
} catch (e) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className={cn(manrope.variable, sora.variable, inter.variable, space.variable, "min-h-screen font-sans antialiased")}>{children}</body>
    </html>
  );
}
