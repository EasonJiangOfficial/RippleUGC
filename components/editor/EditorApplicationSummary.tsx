"use client";

/**
 * THE ANSWERS, READ BACK. One renderer, two readers:
 *
 *   · the APPLICANT, on `/become-editor` while they wait — so "did I send the
 *     right link?" is answerable without support, which is the whole reason a
 *     pending application is editable at all; and
 *   · the OWNER, in the admin editors tab, which is where the decision is
 *     actually made. Half the value of collecting answers is on the review side:
 *     an Approve button next to nothing is the state this feature exists to fix.
 *
 * ONE component, because two would drift, and the day they drifted the applicant
 * would be looking at a different application from the one being judged.
 *
 * ⚠️ `rel="noopener noreferrer"` ON EVERY LINK, AND `target="_blank"`. These are
 * URLs a STRANGER typed and an ADMIN clicks. `noopener` is what stops the opened
 * page reaching back through `window.opener`; the new tab is what stops the
 * admin losing the approval queue to somebody's portfolio site. The scheme was
 * already forced to http/https at the boundary (`isHttpUrl`), and it is checked
 * AGAIN here — a stored blob is data, and this component renders blobs that were
 * written before any given version of the validator existed.
 */
import { ExternalLink } from "lucide-react";
import {
  EDITOR_SOFTWARE_OPTIONS,
  EDITOR_TURNAROUND_OPTIONS,
  EDITOR_YEARS_OPTIONS,
  isHttpUrl,
  labelFor,
  messageKeyFor,
  type EditorApplicationAnswers,
} from "@/lib/editor/application";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey } from "@/lib/i18n/catalogue";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-[9.5rem_1fr] sm:gap-3">
      <dt className="font-mono text-micro uppercase leading-5 text-themed-dim">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-sm text-themed">{children}</dd>
    </div>
  );
}

export function EditorApplicationSummary({
  answers,
  testId,
}: {
  /** Null for an editor an admin added directly — they never filled a form in. */
  answers: EditorApplicationAnswers | null;
  testId?: string;
}) {
  const t = useEditorT("workspace");

  /**
   * ⚠️ TWO READERS, ONE COMPONENT. The APPLICANT reads this back under "What
   * you sent" inside `EditorLocaleProvider`; the ADMIN reads the same rows in
   * app/admin/components/AdminEditorsTab.tsx, which is OUTSIDE it. That needs
   * no branch: `useEditorT` returns the English translator when it finds no
   * provider, so the admin keeps English for free.
   *
   * Falls back to `labelFor` (the raw English `label`, or the stored value
   * itself) for an option that no longer exists — a retired answer sitting in
   * an old application must still render as something.
   */
  const translateOption = (
    options: readonly { value: string; label: string; key: MessageKey<"workspace"> }[],
    value: string | null | undefined,
  ): string | null => {
    const key = messageKeyFor(options, value);
    return key ? t(key) : labelFor(options, value);
  };
  if (!answers) {
    return (
      <p data-testid={testId} className="text-sm text-themed-muted">
        {t("summary.empty")}
      </p>
    );
  }

  const software = (answers.software ?? [])
    .map((s) =>
      s === "OTHER"
        ? answers.softwareOther || t("summary.software.other")
        : translateOption(EDITOR_SOFTWARE_OPTIONS, s),
    )
    .filter(Boolean)
    .join(", ");

  const links = (answers.portfolioUrls ?? []).filter(isHttpUrl);
  const rejected = (answers.portfolioUrls ?? []).length - links.length;

  return (
    <dl data-testid={testId} className="space-y-2.5">
      <Row label={t("summary.row.portfolio")}>
        {links.length === 0 ? (
          <span className="text-themed-muted">
            {t("summary.portfolio.none")}
          </span>
        ) : (
          <ul className="space-y-1">
            {links.map((url) => (
              <li key={url}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-start gap-1.5 break-all text-[var(--link)] underline-offset-4 hover:underline"
                >
                  <ExternalLink size={13} aria-hidden className="mt-1 shrink-0" />
                  {url}
                </a>
              </li>
            ))}
          </ul>
        )}
        {rejected > 0 && (
          // Silently dropping them would make the list look shorter than what
          // the applicant sent, and the reviewer would never know.
          <p className="mt-1 text-xs text-[var(--color-warning)]">
            {rejected === 1
              ? t("summary.portfolio.droppedOne", { count: rejected })
              : t("summary.portfolio.droppedMany", { count: rejected })}
          </p>
        )}
      </Row>

      <Row label={t("summary.row.experience")}>
        {translateOption(EDITOR_YEARS_OPTIONS, answers.yearsEditing) ?? "—"}
      </Row>
      <Row label={t("summary.row.software")}>{software || "—"}</Row>
      <Row label={t("summary.row.capacity")}>
        {answers.weeklyVideoCapacity
          ? answers.weeklyVideoCapacity === 1
            ? t("summary.capacity.one", { count: answers.weeklyVideoCapacity })
            : t("summary.capacity.many", { count: answers.weeklyVideoCapacity })
          : "—"}
      </Row>
      <Row label={t("summary.row.turnaround")}>
        {translateOption(EDITOR_TURNAROUND_OPTIONS, answers.turnaround) ?? "—"}
      </Row>
      <Row label={t("summary.row.discord")}>
        <span className="font-mono">{answers.discordHandle || "—"}</span>
      </Row>
      {answers.niches ? <Row label={t("summary.row.niches")}>{answers.niches}</Row> : null}
      {answers.timezone ? (
        <Row label={t("summary.row.timezone")}>
          <span className="font-mono">{answers.timezone}</span>
        </Row>
      ) : null}
      {answers.notes ? (
        <Row label={t("summary.row.notes")}>
          <p className="whitespace-pre-wrap">{answers.notes}</p>
        </Row>
      ) : null}
    </dl>
  );
}
