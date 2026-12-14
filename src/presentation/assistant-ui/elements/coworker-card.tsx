"use client";

import type { ReactNode } from "react";
import { ChevronDownIcon, MessageSquareIcon } from "lucide-react";
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from "./collapsible-root";

/** One disclosure for both sides of a verified handoff. Keep the receipt visible. */
export function CoworkerCard({ title, status, children }: { title: string; status: string; children: ReactNode }) {
  return (
    <CollapsibleRoot className="rich coworker-card" aria-label="Colleague communication">
      <CollapsibleTrigger type="button" className="owner-line">
        <MessageSquareIcon size={16} aria-hidden />
        <span className="owner-line-text">{title}</span>
        <span className="text-muted-foreground text-xs" role="status">{status}</span>
        <ChevronDownIcon size={14} aria-hidden className="owner-line-chevron" />
      </CollapsibleTrigger>
      <CollapsibleContent className="owner-settled-body whitespace-pre-wrap wrap-break-word">{children}</CollapsibleContent>
    </CollapsibleRoot>
  );
}
