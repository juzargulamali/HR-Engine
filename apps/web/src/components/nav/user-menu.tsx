"use client";

import Link from "next/link";
import { ChevronsUpDown, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { InstallEntry } from "@/components/pwa/install-sheet";
import { approvedStaffInstallUrl } from "@/lib/pwa/config";
import { cn } from "@/lib/utils";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

/**
 * The sidebar footer identity block — also where role badges now live
 * (moved out of the permanent header, which just got cluttered by them).
 * `signOutSlot` is a server-rendered <form action={signOut}>...</form>
 * passed down from AppShell — Server Actions render fine as a prop into a
 * client component, so there's no need to re-plumb the action itself here.
 */
export function UserMenu({
  fullName,
  email,
  roleLabels,
  signOutSlot,
  collapsed = false,
  side = "bottom",
}: {
  fullName: string;
  email: string | null;
  roleLabels: string[];
  signOutSlot: React.ReactNode;
  collapsed?: boolean;
  side?: "top" | "bottom";
}) {
  return (
    <DropdownMenu
      align="start"
      side={side}
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-label={collapsed ? `Account menu for ${fullName}` : undefined}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-md py-2 text-left transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            collapsed ? "justify-center px-0" : "px-2",
          )}
        >
          <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full brand-gradient text-xs font-semibold text-primary-foreground">
            {initials(fullName)}
          </span>
          {collapsed ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{fullName}</span>
                <span className="block truncate text-sm text-muted-foreground">{roleLabels[0] ?? "No role assigned"}</span>
              </span>
              <ChevronsUpDown className="h-3.5 w-3.5 flex-none text-muted-foreground" aria-hidden />
            </>
          )}
        </button>
      )}
    >
      {({ close }) => (
      <>
      <div className="px-2.5 py-2">
        <p className="truncate text-sm font-medium">{fullName}</p>
        {email ? <p className="truncate text-sm text-muted-foreground">{email}</p> : null}
        {roleLabels.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {roleLabels.map((label) => (
              <Badge key={label} variant="brand" className="text-xs">
                {label}
              </Badge>
            ))}
          </div>
        ) : (
          <Badge variant="outline" className="mt-1.5 text-xs">
            No role assigned yet
          </Badge>
        )}
      </div>
      <div className="my-1 h-px bg-border" />
      <Link
        href="/account/security"
        role="menuitem"
        className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
        Account &amp; security
      </Link>
      <ThemeToggle variant="menu-item" />
      {/* Optional help to install the app; hidden inside the installed app. The phone QR appears only for the owner-approved public address (unset until the cutover). */}
      <InstallEntry qrUrl={approvedStaffInstallUrl(process.env.NEXT_PUBLIC_STAFF_INSTALL_URL)} onActivate={close} />
      <div className="my-1 h-px bg-border" />
      <div className="px-1 [&_button]:w-full [&_button]:justify-start">{signOutSlot}</div>
      </>
      )}
    </DropdownMenu>
  );
}
