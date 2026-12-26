"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils";

function describe(openSince: string | null, nowMs: number): { short: string; spoken: string } | null {
  if (!openSince) return null;
  const minutes = Math.max(0, Math.floor((nowMs - new Date(openSince).getTime()) / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { short: h > 0 ? `${h}h ${m}m` : `${m}m`, spoken: `${h > 0 ? `${h} hour${h === 1 ? "" : "s"} ` : ""}${m} minute${m === 1 ? "" : "s"}` };
}

/**
 * Compact attendance status for the header: always one tap from the real clock page, where Clock In / Clock Out live. The
 * state is written as text ("Clocked in · 1h 28m" / "Not clocked in"), never colour alone. `openSince` is the start of the
 * employee's open attendance session (null = no open session), `serverNowIso` makes the first render match the server's.
 */
export function ClockChip({ openSince, serverNowIso, unknown = false, className }: { openSince: string | null; serverNowIso: string; /** The status could not be read. Never shown as "Not clocked in". */ unknown?: boolean; className?: string }) {
  const router = useRouter();
  const [nowMs, setNowMs] = useState(() => new Date(serverNowIso).getTime());
  useEffect(() => {
    // Deferred a tick (same pattern as theme-toggle.tsx): resync with the real clock right after mount, then once a minute.
    Promise.resolve().then(() => setNowMs(Date.now()));
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const d = describe(openSince, nowMs);
  const clockedIn = d !== null;
  if (unknown) {
    return (
      <span className={cn("os-top-ctl flex h-9 flex-none gap-1 pl-3 pr-1 text-os-ui font-medium in-[.os-signature]:pointer-coarse:min-h-[40px]!", className)}>
        <Link href="/attendance-clock" aria-label="Attendance status could not be loaded. Open the attendance clock to check." className="flex items-center gap-1.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Clock className="h-3.5 w-3.5 flex-none" aria-hidden />
          {/* A shorter visible label on narrow phones, so the header is not wider than the screen (a wider page pushes the fixed bottom notices off the visible area). The link keeps its full accessible description. */}
          <span className="whitespace-nowrap min-[420px]:hidden">Status unknown</span>
          <span className="hidden whitespace-nowrap min-[420px]:inline">Clock status unknown</span>
        </Link>
        <button
          type="button"
          onClick={() => router.refresh()}
          aria-label="Try loading the clock status again"
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden />
        </button>
      </span>
    );
  }
  return (
    <Link
      href="/attendance-clock"
      aria-label={clockedIn ? `Attendance: clocked in for ${d.spoken}. Open the attendance clock.` : "Attendance: not clocked in. Open the attendance clock."}
      className={cn(
        "os-top-ctl flex h-9 flex-none gap-1.5 px-3 text-os-ui font-medium in-[.os-signature]:pointer-coarse:min-h-[40px]!",
        clockedIn ? "!border-success/60 !bg-success/10 text-success" : "",
        className,
      )}
    >
      <Clock className="h-3.5 w-3.5 flex-none" aria-hidden />
      {/* Below 360 px the label is shortened (the link's accessible name above always carries the full words) so the header row fits at 320 px without hiding overflow or shrinking a tap target. */}
      <span className="whitespace-nowrap max-[359px]:hidden">{clockedIn ? `Clocked in · ${d.short}` : "Not clocked in"}</span>
      <span className="hidden whitespace-nowrap max-[359px]:inline" aria-hidden data-testid="clock-chip-short">{clockedIn ? `In · ${d.short}` : "Not in"}</span>
    </Link>
  );
}
