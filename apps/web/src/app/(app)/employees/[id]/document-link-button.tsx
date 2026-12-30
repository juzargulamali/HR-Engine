"use client";

import { useState, useTransition } from "react";
import { openDocumentLink } from "@/lib/actions/documentLinks";

/**
 * View / Download for one HR document. The link is asked for when the button is pressed and works for about a minute, so no file link sits
 * in the page for every document. The new tab is opened first (inside the click, so the browser allows it) and pointed at the file once
 * the link arrives; if it is refused, the tab is closed and the reason is shown here.
 */
export function DocumentLinkButton({ store, documentId, label = "View / Download" }: { store: "employee" | "identity" | "letter" | "insurance" | "receipt" | "expense" | "expense-proof"; documentId: string; label?: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className="text-sm text-accent hover:underline disabled:opacity-60"
        data-testid={`open-document-${documentId}`}
        onClick={() => {
          setError(null);
          const tab = window.open("", "_blank");
          if (tab) tab.opener = null;
          startTransition(async () => {
            let result: Awaited<ReturnType<typeof openDocumentLink>>;
            try {
              result = await openDocumentLink(store, documentId);
            } catch {
              result = { url: null, error: "The file link could not be made. Check your connection and try again." };
            }
            if (result.url) {
              if (tab) tab.location.href = result.url;
              else window.location.assign(result.url);
            } else {
              tab?.close();
              setError(result.error);
            }
          });
        }}
      >
        {pending ? "Opening…" : label}
      </button>
      {error ? <span role="alert" className="text-sm text-destructive">{error}</span> : null}
    </span>
  );
}
