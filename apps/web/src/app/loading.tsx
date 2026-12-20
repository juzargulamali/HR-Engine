import Image from "next/image";

/**
 * The brief branded loading state for a slow first start of a signed-in screen (the root boundary covers the shell while its data is read). It is plain markup drawn as soon as the
 * server starts answering: no timer and no artificial delay, so a fast start never shows it for longer than the server takes. Moving between screens inside the app uses the
 * signed-in area's own skeleton (app/(app)/loading.tsx), so this does not replay on navigation. The navy matches the manifest's background colour, so the operating system's
 * launch splash hands over to it without a flash.
 */
export default function RootLoading() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading Enginious OS" data-testid="boot-loading" className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-[#0b1624] text-[#e6f4f7]">
      <Image src="/brand/enginious-os-lockup-dark.png" alt="Enginious OS" width={386} height={62} priority className="h-auto w-[min(70vw,386px)]" />
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="h-1 w-24 overflow-hidden rounded-full bg-[#16314a]"><div className="h-full w-1/2 animate-pulse rounded-full bg-[#00cde2]" /></div>
    </div>
  );
}
