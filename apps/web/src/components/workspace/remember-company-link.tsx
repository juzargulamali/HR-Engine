"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { WORK_COMPANY_COOKIE } from "@/lib/company/work-company";

/** A chooser link that keeps the person's explicit choice for this signed-in session: a session cookie holding ids only, checked again on the server. */
export function RememberCompanyLink({ binding, companyId, ...props }: ComponentProps<typeof Link> & { binding: string; companyId: string }) {
  return <Link {...props} onClick={() => { document.cookie = `${WORK_COMPANY_COOKIE}=${binding}:${companyId}; path=/; samesite=lax`; }} />;
}
