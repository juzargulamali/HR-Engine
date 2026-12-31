"use client";

/** Takes the reviewer to the first thing they can act on, in the order the page draws it. */
export function ReviewNext() {
  return (
    <button
      type="button"
      className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onClick={() => {
        const target = document.querySelector<HTMLElement>("[data-actionable]");
        if (!target) return;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: "center" });
      }}
    >
      Review next
    </button>
  );
}
