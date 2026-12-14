"use client";

import type { ConversationColleagueMessage } from "../../../application/conversation-contract";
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

export type CoworkerReceipt = ConversationColleagueMessage & {
  replies?: readonly ConversationColleagueMessage[];
  grouped?: boolean;
};

export function CoworkerExchange({ receipt, incoming = false }: { receipt: CoworkerReceipt; incoming?: boolean }) {
  if (receipt.grouped) return null;
  const labels = {queued:"Queued · not sent",submitted:"Submitted · delivery not confirmed",delivered:"Sent",rejected:"Not delivered",uncertain:"Delivery unconfirmed",replied:"Reply received"};
  const last = receipt.replies?.at(-1);
  const employee = incoming ? receipt.recipientId : receipt.senderId;
  const status = last ? (last.recipientId === employee ? "Reply received" : "Reply sent")
    : incoming ? (receipt.replyTo ? "Reply" : "Delivered message")
    : (labels[receipt.status] ?? "Delivery unconfirmed") + (receipt.replyTo ? " · Reply" : "");
  return <CoworkerCard title={receipt.senderName + " to " + receipt.recipientName} status={status}>
    {last ? [receipt,...receipt.replies ?? []].map(entry =>
      <div key={entry.messageId}><strong className="block">{entry.senderName}</strong><div>{entry.message}</div></div>
    ) : receipt.message}
  </CoworkerCard>;
}
