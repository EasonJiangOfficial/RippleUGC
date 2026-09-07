"use client";

import { useEffect, useState } from "react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { Copy, Check } from "lucide-react";
import type { AssignedEditorContact as Contact } from "@/lib/editor/editor-contact-types";

export function AssignedEditorContact({
  contact,
}: {
  contact: Contact | null | undefined;
}) {
  const t = useEditorT("workspace");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setCopied(false);
  }, [contact?.discordMention]);
  if (!contact) return null;
  if (contact.state === "WAITING")
    return (
      <p
        className="text-xs text-themed-muted"
        data-testid="assigned-editor-waiting"
      >
        {t("editorContact.waiting")}
      </p>
    );
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-themed-muted"
      data-testid="assigned-editor-contact"
    >
      <span>{t("editorContact.editor")}{contact.name ? ` · ${contact.name}` : ""}</span>
      {contact.discordUsername ? (
        <span className="break-all font-medium text-themed">
          @{contact.discordUsername}
        </span>
      ) : (
        <span>{t("editorContact.unavailable")}</span>
      )}
      {contact.discordMention && contact.discordUsername ? (
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-themed-muted hover:text-themed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label={t("editorContact.copyLabel")}
          onClick={async (event) => {
            event.stopPropagation();
            try {
              await navigator.clipboard.writeText(contact.discordMention!);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? (
            <Check className="h-3 w-3" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          <span>{copied ? t("editorContact.copied") : t("editorContact.copy")}</span>
        </button>
      ) : null}
    </div>
  );
}

/** For creator post details; the endpoint resolves ownership and assignment. */
export function PostEditorContact({ postId }: { postId: string }) {
  const [contact, setContact] = useState<Contact | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setContact(null);
    fetch(`/api/posts/${encodeURIComponent(postId)}/editor-contact`, {
      signal: controller.signal,
    })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!controller.signal.aborted) setContact(data?.editorContact ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [postId]);
  return <AssignedEditorContact contact={contact} />;
}
