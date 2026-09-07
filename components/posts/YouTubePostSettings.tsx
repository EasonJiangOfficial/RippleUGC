/**
 * YouTube per-post settings section for the post planner.
 *
 * Renders the metadata YouTube needs for every upload:
 *   - Title (≤ 100 chars; prefilled from the caption's first line)
 *   - Privacy (Public / Unlisted / Private)
 *   - Category (curated subset of YouTube videoCategory ids)
 *   - Made for kids (COPPA — defaults to "No", the common UGC case)
 *
 * One instance per selected YouTube account. The made-for-kids choice
 * defaults to "No" (not made for kids) so creators aren't forced to pick on
 * every upload, but the toggle stays visible so it's a reviewable default
 * the user can flip to "Yes" before posting.
 */
"use client";

import {
  YOUTUBE_CATEGORIES,
  DEFAULT_YOUTUBE_CATEGORY_ID,
} from "@/lib/youtube/categories";

// Re-export so existing importers of this component keep working.
export { YOUTUBE_CATEGORIES };

const TITLE_MAX_LEN = 100;

export type YouTubePrivacy = "public" | "unlisted" | "private";

const PRIVACY_LABEL: Record<YouTubePrivacy, string> = {
  public: "Public",
  unlisted: "Unlisted",
  private: "Private",
};

export interface YouTubeSettings {
  /** Video title (≤ 100 chars). */
  title: string;
  privacy: YouTubePrivacy;
  /** YouTube videoCategory id. */
  categoryId: string;
  /**
   * COPPA self-declared made-for-kids flag. `null` means "not chosen yet" —
   * the planner blocks submit until the user explicitly picks. */
  madeForKids: boolean | null;
}

export const DEFAULT_YOUTUBE_SETTINGS: YouTubeSettings = {
  title: "",
  privacy: "public",
  categoryId: DEFAULT_YOUTUBE_CATEGORY_ID, // People & Blogs
  // Default to "not made for kids" — the common case for UGC creators, so
  // they aren't forced to pick on every upload. Stays editable; the
  // made-for-kids toggle is still shown so it's a reviewable default, not a
  // hidden one.
  madeForKids: false,
};

/**
 * Returns true if a YouTube account's settings are complete and
 * submittable. Used by the planner to enable/disable the schedule button
 * and by the posts API as the server-side mirror.
 *   - Title required (non-empty, ≤ 100 chars after trim)
 *   - Category required
 *   - madeForKids must be an explicit boolean (COPPA — no default)
 */
export function isYouTubeSettingsValid(
  s: YouTubeSettings,
): s is YouTubeSettings & { madeForKids: boolean } {
  const title = s.title.trim();
  if (title.length === 0 || title.length > TITLE_MAX_LEN) return false;
  if (!s.categoryId) return false;
  if (s.privacy !== "public" && s.privacy !== "unlisted" && s.privacy !== "private") {
    return false;
  }
  if (typeof s.madeForKids !== "boolean") return false;
  return true;
}

interface Props {
  accountId: string;
  username: string;
  settings: YouTubeSettings;
  onChange: (next: YouTubeSettings) => void;
  /**
   * Whether to show the YouTube category selector. categoryId is only honored
   * on the direct YouTube Data API path (reviewers / YOUTUBE_DIRECT accounts).
   * Post for Me — the path normal users publish through — has no category
   * field, so the selector is hidden for them. Defaults to false (PFM).
   * Title / privacy / made-for-kids are always shown (all required by PFM).
   */
  showCategory?: boolean;
  /**
   * Hide the per-post Title field. Used by the Google Drive folder-level
   * defaults, where there is no single title — the worker derives each
   * auto-imported video's title from its filename. Defaults to true (the
   * per-post planner always shows it).
   */
  showTitle?: boolean;
}

export function YouTubePostSettings({
  accountId,
  username,
  settings,
  onChange,
  showCategory = false,
  showTitle = true,
}: Props) {
  const update = (patch: Partial<YouTubeSettings>): void =>
    onChange({ ...settings, ...patch });

  const title = settings.title;
  const titleTooLong = title.length > TITLE_MAX_LEN;
  const titleMissing = title.trim().length === 0;

  return (
    <div
      className="border border-themed rounded-xl p-4 space-y-4"
      data-testid={`youtube-settings-${accountId}`}
    >
      {/* Account identification */}
      <div className="flex items-center gap-3 pb-2 border-b border-themed">
        <div className="w-9 h-9 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] flex items-center justify-center">
          <svg
            viewBox="0 0 24 24"
            className="w-5 h-5 fill-[var(--color-danger)]"
            aria-hidden="true"
          >
            <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2C0 8.1 0 12 0 12s0 3.9.5 5.8a3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1c.5-1.9.5-5.8.5-5.8s0-3.9-.5-5.8ZM9.6 15.6V8.4l6.2 3.6-6.2 3.6Z" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-themed truncate">
            Posting to <span className="font-semibold">{username}</span>
          </div>
          <div className="text-xs text-themed-dim">YouTube Shorts</div>
        </div>
      </div>

      {/* Title — hidden for folder-level Drive defaults (title derives from
          each video's filename there). */}
      {showTitle && (
        <div>
          <label className="block text-sm font-medium text-themed mb-1">
            Title <span className="text-[var(--color-danger)]">*</span>
          </label>
          <input
            type="text"
            value={title}
            maxLength={TITLE_MAX_LEN + 20 /* allow overrun so the warning shows */}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="Video title for YouTube"
            aria-invalid={titleMissing || titleTooLong}
            aria-required="true"
            /* ⛳ THE DANGER BORDER SURVIVES FOCUS, and that is deliberate.
               It is now the ONLY thing at this field that says "not filled
               in", so letting `focus:border-[var(--color-primary)]` repaint it
               blue the moment the creator clicks in would hide the refusal in
               exactly the state they are most likely to look at it. */
            className={`w-full bg-transparent border rounded-lg px-3 py-2 text-sm focus:outline-none ${
              titleMissing || titleTooLong
                ? "border-[var(--color-danger)] focus:border-[var(--color-danger)]"
                : "border-themed focus:border-[var(--color-primary)]"
            }`}
            data-testid={`youtube-title-${accountId}`}
          />
          {/* ⛔ THE EMPTY-TITLE SENTENCE IS GONE, THE REFUSAL IS NOT.
              Owner, 2026-08-31, screenshotting "Title is required.":
              *"remove the subtext"*. It read as subtext because it WAS eager
              hint text, not an error state: `titleMissing` is just
              `title.trim() === ""`, so it rendered on a field nobody had
              touched yet, before any submit.

              What actually refuses a submit is untouched and still speaks:
              `isYouTubeSettingsValid` gates the schedule handler, which
              toasts *"YouTube @handle: please fill in title + visibility
              before scheduling."* At the field, refusal now shows as a danger
              border plus `aria-invalid` / `aria-required`, and the label keeps
              its `*`. The too-long message stays written out because it
              carries a number the border cannot ("YouTube allows 100
              characters"), and it can only appear after real typing. */}
          <div className="flex items-center justify-between mt-1">
            <span className="text-xs text-themed-dim">
              {!titleMissing && titleTooLong
                ? "Title is too long. YouTube allows 100 characters."
                : ""}
            </span>
            <span
              className={`text-xs ${
                titleTooLong ? "text-[var(--color-danger)]" : "text-themed-dim"
              }`}
            >
              {title.length}/{TITLE_MAX_LEN}
            </span>
          </div>
        </div>
      )}

      {/* Privacy */}
      <div>
        <label className="block text-sm font-medium text-themed mb-1">
          Visibility
        </label>
        <select
          value={settings.privacy}
          onChange={(e) =>
            update({ privacy: e.target.value as YouTubePrivacy })
          }
          className="w-full bg-transparent border border-themed rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-[var(--color-primary)]"
          data-testid={`youtube-privacy-${accountId}`}
        >
          {(Object.keys(PRIVACY_LABEL) as YouTubePrivacy[]).map((p) => (
            <option key={p} value={p}>
              {PRIVACY_LABEL[p]}
            </option>
          ))}
        </select>
      </div>

      {/* Category — only shown for the direct YouTube Data API path
          (reviewers). Post for Me has no category field and ignores it, so we
          hide the selector for normal users to avoid implying it does
          anything. The settings object still carries the default categoryId,
          which the server simply drops on the PFM path. */}
      {showCategory && (
        <div>
          <label className="block text-sm font-medium text-themed mb-1">
            Category
          </label>
          <select
            value={settings.categoryId}
            onChange={(e) => update({ categoryId: e.target.value })}
            className="w-full bg-transparent border border-themed rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-[var(--color-primary)]"
            data-testid={`youtube-category-${accountId}`}
          >
            {YOUTUBE_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Made for kids (COPPA) — required choice, no default */}
      <div>
        <div className="text-sm font-medium text-themed mb-1">
          Is this video made for kids? <span className="text-[var(--color-danger)]">*</span>
        </div>
        <p className="text-xs text-themed-dim mb-2">
          Required by law (COPPA). Regardless of your location, you must
          comply with the Children&apos;s Online Privacy Protection Act.
        </p>
        <div className="space-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name={`youtube-mfk-${accountId}`}
              checked={settings.madeForKids === true}
              onChange={() => update({ madeForKids: true })}
              data-testid={`youtube-mfk-yes-${accountId}`}
            />
            <span className="text-sm text-themed">
              Yes, it&apos;s made for kids
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name={`youtube-mfk-${accountId}`}
              checked={settings.madeForKids === false}
              onChange={() => update({ madeForKids: false })}
              data-testid={`youtube-mfk-no-${accountId}`}
            />
            <span className="text-sm text-themed">
              No, it&apos;s not made for kids
            </span>
          </label>
        </div>
        {settings.madeForKids === null && (
          <p className="text-xs text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] rounded-lg p-2 mt-2">
            You must pick whether this video is made for kids before posting.
          </p>
        )}
      </div>
    </div>
  );
}
