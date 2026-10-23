"use client";

/**
 * One fetch of GET /api/creator/editors.sendClips for Auto Poster surfaces.
 * Callers: app/posts/create/page.tsx provider; SendClipsToEditorButton;
 * CreatorEditorRoster. Owner: planner + New video + slideout share the gate.
 *
 * THE SERVER IS THE AUTHORITY. `sendClips` comes straight from
 * lib/editor/editing-access.ts `resolveSendClipsAccess` — an org-assigned
 * editor OR a pool-eligible plan (owner, 2026-08-27), so a Lite creator WITH
 * an assigned editor is allowed and a Pro creator with none is too. No
 * surface may recompute that rule from a plan string: read `allowed`.
 *
 * The provider is an OPTIMISATION, not a requirement: it shares one fetch
 * across the many planner rows on /posts/create. `useSendClipsAccess` fetches
 * for itself when no provider is mounted, so a surface added outside one (the
 * post detail page) still gets the real answer instead of sitting on the
 * loading state forever and silently rendering nothing.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  SEND_CLIPS_FALLBACK_LABEL,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";
import type {
  AssignedEditor,
  SendClipsAccess,
} from "@/lib/editor/editing-access";

export type SendClipsAccessState = SendClipsAccess & {
  status: "loading" | "ready";
  /**
   * The creator's OWN auto-editing switch (User.autoEditingEnabled).
   *
   * A sibling of `sendClips`, not a field inside it: `SendClipsAccess` is the
   * server's authorization answer and is owned by lib/editor/editing-access.ts.
   * This is a preference. They compose in `canSeeAutoEditingUi`.
   *
   * Defaults TRUE everywhere it cannot be read — a payload that predates the
   * column, or a failed fetch, must not silently hide a working feature.
   */
  autoEditingEnabled: boolean;
  /**
   * Posts this creator may still create today, or `null` for an uncapped plan.
   *
   * The ONE field that replaced V2's `balanceCredits` / `requiredCredits` /
   * `creditMetered` / `trialEditsRemaining`. Main has no credit system, so the
   * only number a batch can be priced against is the day cap
   * (`PLAN_LIMITS[plan].postsPerDay`), and `lib/planner/batch-handoff.ts` quotes
   * the whole batch against it BEFORE the first row is minted.
   *
   * ⚠️ `null` ALSO COVERS AN UNREADABLE PAYLOAD, i.e. it fails OPEN on the day
   * cap alone. That is deliberate and it is the `autoEditingEnabled` precedent:
   * a stale deploy that omits the key must not refuse every batch. Failing
   * closed on the WHOLE gate is a different question and is still answered that
   * way, by `status: "loading"` mapping to a null gate.
   */
  remainingPostsToday: number | null;
};

interface SharedAccess {
  readonly states: Record<string, SendClipsAccessState>;
  /** Idempotently ensure this org's answer is fetched. */
  readonly request: (key: string) => void;
}

const SendClipsAccessContext = createContext<SharedAccess | null>(null);

const LOADING: SendClipsAccessState = {
  status: "loading",
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: SEND_CLIPS_FALLBACK_LABEL,
  editors: [],
  defaultEditorUserId: null,
  // FAIL CLOSED while the answer is unknown. `status: "loading"` already gates
  // every caller, but a `true` here would light the pool option for one tick.
  poolEligible: false,
  autoEditingEnabled: true,
  remainingPostsToday: null,
};

/** Every assigned editor the payload names, in the server's order. */
function parseEditors(raw: unknown): AssignedEditor[] {
  if (!Array.isArray(raw)) return [];
  const out: AssignedEditor[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { userId?: unknown; name?: unknown; brandId?: unknown };
    if (typeof row.userId !== "string" || !row.userId) continue;
    out.push({
      userId: row.userId,
      name:
        typeof row.name === "string" && row.name.trim() ? row.name.trim() : null,
      brandId: typeof row.brandId === "string" ? row.brandId : "",
    });
  }
  return out;
}

/**
 * `remainingPostsToday`, `null` for an uncapped plan AND for anything
 * unreadable. See the field's docblock for why unreadable reads as uncapped.
 */
function parseRemainingPostsToday(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const raw = (data as { remainingPostsToday?: unknown }).remainingPostsToday;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.trunc(raw));
}

/** `autoEditing.enabled`, defaulting TRUE for anything unreadable. */
function parseAutoEditing(data: unknown): boolean {
  if (!data || typeof data !== "object") return true;
  const raw = (data as { autoEditing?: unknown }).autoEditing;
  if (!raw || typeof raw !== "object") return true;
  return (raw as { enabled?: unknown }).enabled !== false;
}

function parseSendClips(data: unknown): SendClipsAccess {
  const raw =
    data && typeof data === "object" && "sendClips" in data
      ? (data as { sendClips?: unknown }).sendClips
      : null;
  if (!raw || typeof raw !== "object") {
    return {
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: SEND_CLIPS_FALLBACK_LABEL,
      editors: [],
      defaultEditorUserId: null,
      poolEligible: false,
    };
  }
  const row = raw as {
    allowed?: unknown;
    hasAssignedEditor?: unknown;
    editorName?: unknown;
    label?: unknown;
    editors?: unknown;
    defaultEditorUserId?: unknown;
    poolEligible?: unknown;
  };
  const editors = parseEditors(row.editors);
  const editorName =
    typeof row.editorName === "string" && row.editorName.trim()
      ? row.editorName.trim()
      : null;
  return {
    allowed: row.allowed === true,
    hasAssignedEditor: row.hasAssignedEditor === true,
    editorName,
    label:
      typeof row.label === "string" && row.label.trim()
        ? row.label
        : sendClipsToEditorLabel(editorName),
    editors,
    defaultEditorUserId:
      typeof row.defaultEditorUserId === "string" &&
      editors.some((e) => e.userId === row.defaultEditorUserId)
        ? row.defaultEditorUserId
        : (editors[0]?.userId ?? null),
    // `=== true`, like `allowed` above: an older payload that predates the
    // field must not open Ripple's pool. Fail closed.
    poolEligible: row.poolEligible === true,
  };
}

/**
 * ── Why access is keyed by org ────────────────────────────────────────────
 *
 * `resolveSendClipsAccess` counts an EditorAssignment only in the org it asks
 * about, and the server HAND_OFF asks about the POST's org. One whole-account
 * answer therefore cannot be right for a planner holding rows from several
 * brands: a creator with an editor in Community B saw an ENABLED button on a
 * Brand A post and got a server refusal on press. So the answer is cached PER
 * `brandId`, and `""` is the unscoped whole-account question a campaign-less
 * post asks.
 */
function accessUrl(key: string): string {
  const scoped = key ? `&brandId=${encodeURIComponent(key)}` : "";
  return `/api/creator/editors?period=30d${scoped}`;
}

/**
 * The one fetch. `enabled` is false when a provider above us already did it,
 * so the hook order stays identical either way (no conditional hooks).
 */
function useFetchedSendClipsAccess(
  enabled: boolean,
  key: string,
): SendClipsAccessState {
  const [value, setValue] = useState<SendClipsAccessState>(LOADING);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(accessUrl(key));
        const data: unknown = res.ok ? await res.json() : null;
        if (cancelled) return;
        setValue({
          status: "ready",
          ...parseSendClips(data),
          autoEditingEnabled: parseAutoEditing(data),
          remainingPostsToday: parseRemainingPostsToday(data),
        });
      } catch {
        if (!cancelled) {
          setValue({
            status: "ready",
            ...parseSendClips(null),
            autoEditingEnabled: true,
            remainingPostsToday: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, key]);

  return value;
}

export function SendClipsAccessProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [states, setStates] = useState<Record<string, SendClipsAccessState>>({});
  // Keys already fetched (or in flight). A ref, not state — asking twice for
  // the same org must not re-render, and N planner rows in one brand must cost
  // ONE request, not N.
  const asked = useRef<Set<string>>(new Set());

  const request = useCallback((key: string) => {
    if (asked.current.has(key)) return;
    asked.current.add(key);
    void (async () => {
      let next: SendClipsAccessState;
      try {
        const res = await fetch(accessUrl(key));
        const data: unknown = res.ok ? await res.json() : null;
        next = {
          status: "ready",
          ...parseSendClips(data),
          autoEditingEnabled: parseAutoEditing(data),
          remainingPostsToday: parseRemainingPostsToday(data),
        };
      } catch {
        next = {
          status: "ready",
          ...parseSendClips(null),
          autoEditingEnabled: true,
          remainingPostsToday: null,
        };
      }
      setStates((prev) => ({ ...prev, [key]: next }));
    })();
  }, []);

  const value = useMemo(() => ({ states, request }), [states, request]);

  return (
    <SendClipsAccessContext.Provider value={value}>
      {children}
    </SendClipsAccessContext.Provider>
  );
}

/**
 * `brandId` is the post's `campaign.brandId`. Omit it for a campaign-less post
 * (it has no org, so the whole-account answer IS the server's answer).
 */
export function useSendClipsAccess(
  brandId?: string | null,
): SendClipsAccessState {
  const shared = useContext(SendClipsAccessContext);
  const key = brandId ?? "";
  const sharedRequest = shared?.request;
  useEffect(() => {
    sharedRequest?.(key);
  }, [sharedRequest, key]);
  // No provider mounted (the post detail page) — fetch for ourselves rather
  // than sitting on the loading state forever and rendering nothing.
  const own = useFetchedSendClipsAccess(shared === null, key);
  return shared ? (shared.states[key] ?? LOADING) : own;
}
