"use client";

import { useLinkStatus } from "next/link";

/**
 * Put inside a <Link> that switches a view of the same screen: while the new view is on its way, the control that was pressed shows it, so a slow connection does not look
 * like a press that did nothing. Nothing moves (the mark sits inside the control's own box) and it goes when the page arrives. The link needs `relative`.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <>
      <span aria-hidden data-testid="link-pending" className="pointer-events-none absolute inset-x-2 bottom-0.5 h-0.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" />
      <span role="status" className="sr-only">Loading</span>
    </>
  );
}
