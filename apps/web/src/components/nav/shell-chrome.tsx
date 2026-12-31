"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellRing, Briefcase, Clock, LayoutDashboard, Menu, MoreHorizontal, UserRound } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { ThemeSwitch } from "@/components/theme/theme-toggle";
import { DisplaySettings } from "@/components/display/display-settings";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./command-palette";
import { ClockChip } from "./clock-chip";
import { UserMenu } from "./user-menu";
import { BrandMark, ModuleNavigation } from "./sidebar-nav";
import { activeModuleId, breadcrumbFor, navGroupsFromModules, type NavModuleData } from "./nav-groups";

interface ShellChromeProps {
  modules: NavModuleData[];
  showAlertsLink: boolean;
  /** Only people linked to an employee record have a clock. */
  isEmployee: boolean;
  /** Start of the employee's open attendance session, or null. */
  clockOpenSince: string | null;
  /** The status could not be read: unknown, not "not clocked in". */
  clockLoadFailed?: boolean;
  serverNowIso: string;
  fullName: string;
  email: string | null;
  roleLabels: string[];
  signOutSlot: React.ReactNode;
}

function Crumbs({ modules }: { modules: NavModuleData[] }) {
  const pathname = usePathname();
  const { module, page } = breadcrumbFor(pathname, modules);
  if (!module) return <p className="truncate text-sm text-muted-foreground max-[30rem]:hidden">ENGINIOUS OS</p>;
  return (
    <p className="os-page-title truncate text-sm text-muted-foreground max-lg:hidden">
      <span className={page ? "" : "font-medium text-foreground"}>{module}</span>
      {page ? (
        <>
          {" "}
          <span aria-hidden>/</span> <span className="font-medium text-foreground">{page}</span>
        </>
      ) : null}
    </p>
  );
}

/**
 * Header (breadcrumb, search, attendance status, alerts, theme), the mobile menu drawer and the mobile bottom bar. The
 * bottom bar offers only places this person can actually go: Sales only with a Sales grant, Clock only for an employee.
 */
export function ShellChrome({ modules, showAlertsLink, isEmployee, clockOpenSince, clockLoadFailed = false, serverNowIso, fullName, email, roleLabels, signOutSlot }: ShellChromeProps) {
  const [drawer, setDrawer] = useState(false);
  const pathname = usePathname();
  const groups = navGroupsFromModules(modules);
  const active = activeModuleId(pathname, modules);
  const hasSales = modules.some((m) => m.id === "sales");
  const onClockPage = pathname === "/attendance-clock" || pathname.startsWith("/attendance-clock/");

  const tab = "flex min-h-[var(--os-bottomnav-h)] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-center text-os-ui leading-tight";
  const tabClass = (on: boolean) => cn(tab, on ? "font-semibold text-accent" : "font-medium text-muted-foreground hover:text-foreground");

  return (
    <>
      <header className="os-shell-surface os-topbar sticky top-0 z-40 flex items-center gap-2 px-3 sm:px-5 lg:gap-4">
        <button
          type="button"
          aria-label="Open menu"
          onClick={() => setDrawer(true)}
          className="os-top-ctl flex h-9 w-9 flex-none rounded-md lg:hidden in-[.os-signature]:pointer-coarse:min-h-[40px]! in-[.os-signature]:pointer-coarse:min-w-[40px]!"
        >
          <Menu className="h-5 w-5" aria-hidden />
        </button>
        <Link href="/" aria-label="ENGINIOUS OS, My Day" className="os-topbar-logo flex flex-none items-center justify-center rounded-md max-[359px]:hidden lg:hidden in-[.os-signature]:pointer-coarse:min-h-[40px] in-[.os-signature]:pointer-coarse:min-w-[40px]">
          <Image src="/brand/enginious-os-symbol-dark.png" alt="" width={255} height={181} priority style={{ height: 24, width: "auto" }} />
        </Link>
        <div className="min-w-0 flex-1 lg:flex-none lg:basis-52">
          <Crumbs modules={modules} />
        </div>
        <div className="flex min-w-0 flex-none lg:flex-1">
          <CommandPalette groups={groups} />
        </div>
        <ThemeSwitch className="os-topbar-theme max-lg:ml-auto max-[374px]:hidden!" />
        <div className="flex items-center gap-2 lg:ml-0">
          {/* On a phone the clock is the bottom bar's own tab; the header keeps room for the appearance switch. */}
          {isEmployee ? <span className="contents max-sm:hidden"><ClockChip openSince={clockOpenSince} unknown={clockLoadFailed} serverNowIso={serverNowIso} /></span> : null}
          {showAlertsLink ? (
            <Link href="/alerts" aria-label="Alerts" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "os-top-ctl hidden h-9 w-9 in-[.os-signature]:pointer-coarse:w-[40px] px-0 lg:inline-flex")}>
              <BellRing className="h-4 w-4" aria-hidden />
            </Link>
          ) : null}
          {/* Phone: the seats of the JARVIS and Chat buttons, so neither floats over the page. Each takes room only when its button exists (os-signature.css). */}
          <span aria-hidden className="os-fab-seat os-fab-seat-jarvis" />
          <span aria-hidden className="os-fab-seat os-fab-seat-chat" />
          <DisplaySettings className="in-[.os-signature]:pointer-coarse:min-h-[40px]! in-[.os-signature]:pointer-coarse:min-w-[40px]!" />
        </div>
      </header>

      <div className="os-shell-surface" style={{ display: "contents", background: "none" }}>
      <Drawer open={drawer} onClose={() => setDrawer(false)} title="ENGINIOUS OS menu">
        <div className="flex h-full flex-col">
          <BrandMark />
          <ModuleNavigation modules={modules} onNavigate={() => setDrawer(false)} />
          <div className="border-t border-border p-2">
            <UserMenu fullName={fullName} email={email} roleLabels={roleLabels} signOutSlot={signOutSlot} side="top" />
          </div>
        </div>
      </Drawer>
      </div>

      <nav aria-label="Primary" className="os-shell-surface os-bottomnav fixed inset-x-0 bottom-0 z-40 flex border-t border-border pb-[env(safe-area-inset-bottom)] lg:hidden">
        <Link href="/" aria-current={active === "my-day" ? "page" : undefined} className={tabClass(active === "my-day")}>
          <LayoutDashboard className="h-5 w-5" aria-hidden />
          <span>My Day</span>
        </Link>
        {hasSales ? (
          <Link href="/sales/follow-ups" aria-current={active === "sales" ? "page" : undefined} className={tabClass(active === "sales")}>
            <Briefcase className="h-5 w-5" aria-hidden />
            <span>Sales</span>
          </Link>
        ) : null}
        {isEmployee ? (
          <Link href="/attendance-clock" aria-current={onClockPage ? "page" : undefined} className={tabClass(onClockPage)}>
            <Clock className="h-5 w-5" aria-hidden />
            <span>{clockLoadFailed ? "Clock" : clockOpenSince ? "Clocked in" : "Clock"}</span>
          </Link>
        ) : null}
        <Link href="/profile" aria-current={active === "me" && !onClockPage ? "page" : undefined} className={tabClass(active === "me" && !onClockPage)}>
          <UserRound className="h-5 w-5" aria-hidden />
          <span>Me</span>
        </Link>
        <button type="button" onClick={() => setDrawer(true)} className={tabClass(false)}>
          <MoreHorizontal className="h-5 w-5" aria-hidden />
          <span>More</span>
        </button>
      </nav>
    </>
  );
}
