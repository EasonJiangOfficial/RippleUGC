"use client";

/**
 * components/discord/useAutoEditGate.ts — THE CLIENT HALF OF THE AUTO-EDIT GATE.
 *
 * ═══ THIS IS THE INTEGRATION POINT FOR THE COMPOSER LANE ═══════════════════
 * `lib/discord/auto-edit-gate.ts` documents how a SERVER route consumes the
 * gate. This is the mirror for a React surface, and it is deliberately
 * self-contained: it imports nothing from `components/posts/composer/**` or
 * `lib/editor/**`, and nothing there has to change shape to use it. The whole
 * contract is one tag:
 *
 *     import { AutoEditGateNotice } from "@/components/discord/AutoEditGateNotice";
 *     <AutoEditGateNotice />
 *
 * or, if the surface wants to DISABLE its own control rather than just explain:
 *
 *     const { gate, status, refresh } = useAutoEditGate();
 *     const blocked = status === "ready" && gate !== null && !gate.allowed;
 *
 * The auto-edit CALL SITE is not wired here on purpose — turning the toggle
 * off, or refusing at publish, belongs to the lane that owns those files.
 *
 * ═══ THE COPY IS THE SERVER'S, NOT OURS ════════════════════════════════════
 * `message` is rendered verbatim. There is exactly ONE hand-written sentence
 * in this pair — the one for "our own endpoint did not answer at all", where
 * by definition there is no server message to render — and it claims nothing
 * about Discord or about what the creator has or has not done.
 *
 * ═══ NEVER TELL A MEMBER THEY ARE NOT A MEMBER ═════════════════════════════
 * The backend distinguishes a 403 (our bot is misconfigured) from a 404 (this
 * person really is not in the guild) so the UI can stop accusing people. The
 * branch that honours that is `userActionable`, NOT `reason`: when it is false
 * the only offer is "try again", never "join the server".
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** Exactly the payload `GET /api/discord/auto-edit-gate` returns. */
export interface AutoEditGatePayload {
  readonly allowed: boolean;
  readonly reason: string;
  readonly message: string;
  readonly joinUrl: string;
  readonly actionLabel: string;
  readonly userActionable: boolean;
  readonly retryAfterSeconds?: number;
}

export type AutoEditGateStatus = "idle" | "loading" | "ready" | "error";

export interface UseAutoEditGateResult {
  readonly status: AutoEditGateStatus;
  /** The server's answer, or null while loading / when the fetch failed. */
  readonly gate: AutoEditGatePayload | null;
  /** Re-ask. Safe to call from a "Try again" button. */
  readonly refresh: () => void;
}

/** The read-only gate endpoint. Always 200 unless the caller is signed out. */
export const AUTO_EDIT_GATE_ENDPOINT = "/api/discord/auto-edit-gate";

/** Minimal shape check — a proxy/HTML error page must not render as a gate. */
function isGatePayload(value: unknown): value is AutoEditGatePayload {
  const v = value as Partial<AutoEditGatePayload> | null;
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.allowed === "boolean" &&
    typeof v.message === "string" &&
    typeof v.reason === "string"
  );
}

export function useAutoEditGate(options?: { enabled?: boolean }): UseAutoEditGateResult {
  const enabled = options?.enabled !== false;
  const [status, setStatus] = useState<AutoEditGateStatus>("idle");
  const [gate, setGate] = useState<AutoEditGatePayload | null>(null);
  const [nonce, setNonce] = useState(0);
  // Guards a late response from a superseded request overwriting a newer one
  // (double-click on "Try again"), and a setState after unmount.
  const runId = useRef(0);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      return;
    }
    const id = ++runId.current;
    let cancelled = false;
    setStatus("loading");

    fetch(AUTO_EDIT_GATE_ENDPOINT, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        // 401 included on purpose: a signed-out client has no gate answer, and
        // pretending it is a Discord problem would be a lie.
        if (!res.ok) return null;
        try {
          return (await res.json()) as unknown;
        } catch {
          return null;
        }
      })
      .then((body) => {
        if (cancelled || id !== runId.current) return;
        if (isGatePayload(body)) {
          setGate(body);
          setStatus("ready");
        } else {
          setGate(null);
          setStatus("error");
        }
      })
      .catch(() => {
        if (cancelled || id !== runId.current) return;
        setGate(null);
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, nonce]);

  return { status, gate, refresh };
}
