/**
 * wizard-connect-persist — sessionStorage persistence for the JOIN wizard's
 * in-progress state, keyed by the MASTER campaign id.
 *
 * WHY THIS EXISTS — the inline-connect round-trip:
 * Step 5 of the join wizard now connects social accounts inline via OAuth. On
 * mobile the OAuth flow is a SAME-TAB redirect (shouldUseRedirectFlow), and a
 * popup-blocked desktop connect ALSO falls back to a same-tab redirect (#897).
 * A same-tab redirect UNLOADS the join wizard page, so all of its client-held
 * state — the edit accumulator, the current step, and which platforms were
 * connected so far — would be lost when the OAuth callback returns the user to
 * /campaigns/join. This module persists that state so the return lands the
 * creator back on step 5 with everything restored.
 *
 * DELIBERATE CONSTRAINT PRESERVED: the join wizard commits NOTHING until Finish
 * (no campaign row exists during the wizard). This persistence is CLIENT-ONLY
 * (sessionStorage) — it never touches the DB — so abandoning the wizard still
 * creates nothing. sessionStorage is tab-scoped and evaporates when the tab
 * closes, so an abandoned wizard leaves no durable residue anywhere.
 *
 * A NAMESPACED SIBLING of the create wizard's readCreateDraft/storeCreateDraft
 * (components/campaigns/wizard/create-wizard-core.ts). It reuses the same
 * technique but under its OWN key and in sessionStorage (not localStorage): the
 * create wizard keys on the CREATED campaign id, but the join wizard has no row
 * yet, so it keys on the MASTER id — the one stable identifier available across
 * the OAuth round-trip (it lives in the /campaigns/join?master=<id> URL).
 */

/** The join wizard's persisted, resumable state (client-only). */
export interface WizardConnectState {
  /** The step the wizard was on when persisted (the connect step, 5). */
  readonly step: number;
  /** The joiner's accumulated edits (the finish-commit body). */
  readonly edits: Record<string, unknown>;
  /**
   * Canonical lowercase platform keys the joiner has connected so far this
   * wizard. Drives the finish-time auto-attach. NEVER account ids — the server
   * re-derives the actual accounts by (sessionUser, platform), so a tampered
   * value can at worst adopt one of the CALLER'S OWN orphaned accounts.
   */
  readonly connectedPlatforms: readonly string[];
}

const KEY_PREFIX = "ripple-join-wizard-connect:";

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.sessionStorage !== "undefined";
}

function keyFor(masterId: string): string {
  return `${KEY_PREFIX}${masterId}`;
}

/** Clamp/validate a parsed value into a WizardConnectState, or null if unusable. */
function coerce(raw: unknown): WizardConnectState | null {
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Partial<WizardConnectState>;
  if (typeof obj.step !== "number" || !Number.isFinite(obj.step)) return null;
  const edits =
    obj.edits !== null && typeof obj.edits === "object" && !Array.isArray(obj.edits)
      ? (obj.edits as Record<string, unknown>)
      : {};
  const connectedPlatforms = Array.isArray(obj.connectedPlatforms)
    ? obj.connectedPlatforms.filter((p): p is string => typeof p === "string")
    : [];
  return { step: Math.round(obj.step), edits, connectedPlatforms };
}

/** Read the persisted wizard state for a master, or null when absent/invalid. */
export function readWizardConnectState(
  masterId: string,
): WizardConnectState | null {
  if (!isBrowser() || !masterId) return null;
  try {
    const raw = window.sessionStorage.getItem(keyFor(masterId));
    if (!raw) return null;
    return coerce(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Persist the wizard state for a master (overwrites any prior snapshot). */
export function persistWizardConnectState(
  masterId: string,
  state: WizardConnectState,
): void {
  if (!isBrowser() || !masterId) return;
  try {
    // De-dup + normalise platforms to lowercase so the finish payload is clean.
    const connectedPlatforms = Array.from(
      new Set(state.connectedPlatforms.map((p) => p.toLowerCase())),
    );
    window.sessionStorage.setItem(
      keyFor(masterId),
      JSON.stringify({
        step: Math.round(state.step),
        edits: state.edits,
        connectedPlatforms,
      }),
    );
  } catch {
    // Storage unavailable (private mode / quota) — the wizard falls back to a
    // fresh restore on return. Never throw from a persistence side effect.
  }
}

/** Clear the persisted state for a master (on finish success or intentional exit). */
export function clearWizardConnectState(masterId: string): void {
  if (!isBrowser() || !masterId) return;
  try {
    window.sessionStorage.removeItem(keyFor(masterId));
  } catch {
    // noop
  }
}
