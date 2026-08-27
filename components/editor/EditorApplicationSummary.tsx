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
  type EditorApplicationAnswers,
} from "@/lib/editor/application";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 sm:grid-cols-[9.5rem_1fr] sm:gap-3">
      <dt className="font-mono text-micro uppercase leading-5 text-themed-muted">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-body-sm text-themed">{children}</dd>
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
  if (!answers) {
    return (
      <p data-testid={testId} className="text-body-sm text-themed-muted">
        No application on file. This editor was added directly by an admin.
      </p>
    );
  }

  const software = (answers.software ?? [])
    .map((s) => (s === "OTHER" ? answers.softwareOther || "Other" : labelFor(EDITOR_SOFTWARE_OPTIONS, s)))
    .filter(Boolean)
    .join(", ");

  const links = (answers.portfolioUrls ?? []).filter(isHttpUrl);
  const rejected = (answers.portfolioUrls ?? []).length - links.length;

  return (
    <dl data-testid={testId} className="space-y-2.5">
      <Row label="Portfolio">
        {links.length === 0 ? (
          <span className="text-themed-muted">No usable link.</span>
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
          <p className="mt-1 text-caption text-[var(--color-warning)]">
            {rejected} link{rejected === 1 ? " was" : "s were"} not http(s) and
            {rejected === 1 ? " is" : " are"} not shown.
          </p>
        )}
      </Row>

      <Row label="Experience">
        {labelFor(EDITOR_YEARS_OPTIONS, answers.yearsEditing) ?? "—"}
      </Row>
      <Row label="Software">{software || "—"}</Row>
      <Row label="Capacity">
        {answers.weeklyVideoCapacity
          ? `${answers.weeklyVideoCapacity} video${answers.weeklyVideoCapacity === 1 ? "" : "s"} / week`
          : "—"}
      </Row>
      <Row label="Turnaround">
        {labelFor(EDITOR_TURNAROUND_OPTIONS, answers.turnaround) ?? "—"}
      </Row>
      <Row label="Discord">
        <span className="font-mono">{answers.discordHandle || "—"}</span>
      </Row>
      {answers.niches ? <Row label="Niches">{answers.niches}</Row> : null}
      {answers.timezone ? (
        <Row label="Timezone">
          <span className="font-mono">{answers.timezone}</span>
        </Row>
      ) : null}
      {answers.notes ? (
        <Row label="Notes">
          <p className="whitespace-pre-wrap">{answers.notes}</p>
        </Row>
      ) : null}
    </dl>
  );
}
