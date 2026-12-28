"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

const KEY = "reports-company";

/** Keeps the company the person chose for this browser session. A company named in the address wins; one they can no longer see is ignored. */
export function CompanyMemory({ allowed }: { allowed: string[] }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  useEffect(() => {
    const chosen = params.get("company");
    try {
      if (chosen) window.sessionStorage.setItem(KEY, chosen);
      else {
        const kept = window.sessionStorage.getItem(KEY);
        if (kept && (kept === "all" || allowed.includes(kept))) {
          const next = new URLSearchParams(params.toString());
          next.set("company", kept);
          router.replace(`${path}?${next.toString()}`);
        }
      }
    } catch { /* storage unavailable: the choice then lasts only in the address */ }
  }, [allowed, params, path, router]);
  return null;
}
