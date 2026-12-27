"use client";

import { MessageCircle } from "lucide-react";
import { openChatGroup } from "@/lib/chat/model";
import { cn } from "@/lib/utils";

/**
 * A project page's shortcut to its conversation: opens the project's group in the app-wide Chat panel, over the current page. It holds no conversation of its own; the panel
 * (and the server behind it) decides whether this person may read the group.
 */
export function ProjectChatButton({ groupId, unread = 0, className, label = "Chat", compact = false, unreadUnknown = false }: { groupId: string; unread?: number; className?: string; label?: string; /** Icon only on a phone (the accessible name is unchanged). */ compact?: boolean; /** The unread count could not be read: the button says so instead of looking like zero. */ unreadUnknown?: boolean }) {
  return (
    <button type="button" onClick={() => openChatGroup(groupId)} data-testid="project-chat-button" aria-label={unread > 0 ? `Open project chat, ${unread} unread` : unreadUnknown ? "Open project chat (unread count could not be loaded)" : "Open project chat"}
      className={cn("inline-flex min-h-10 in-[.os-signature]:pointer-coarse:min-h-[40px] items-center gap-1.5 rounded-md border border-input px-3 text-sm font-medium hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}>
      <MessageCircle className="h-4 w-4" aria-hidden /> <span className={compact ? "max-sm:sr-only" : undefined}>{label}</span>
      {unreadUnknown && unread === 0 ? <span title="The unread count could not be loaded" data-testid="project-chat-unread-unknown" className="rounded-full border border-border px-1.5 text-os-fine font-semibold text-muted-foreground" aria-hidden>?</span> : null}
      {unread > 0 ? <span className="rounded-full bg-accent px-1.5 text-os-fine font-semibold text-accent-foreground">{unread > 99 ? "99+" : unread}</span> : null}
    </button>
  );
}
