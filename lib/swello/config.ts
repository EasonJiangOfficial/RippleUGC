import { getSwelloEnabled } from "@/lib/site-settings";

export const SWELLO_ORIGIN = "https://api.swello.ai";

export interface SwelloConfig {
  apiKey: string;
  timeoutMs?: number;
  maxPages?: number;
}

export function swelloConfig(): SwelloConfig | null {
  const apiKey = process.env.SWELLO_API_KEY?.trim();
  return apiKey ? { apiKey } : null;
}

export function validateSwelloConfig(
  config: SwelloConfig,
): Required<SwelloConfig> {
  if (typeof window !== "undefined") throw new Error("Swello is server-only.");
  if (!config.apiKey || /\s/.test(config.apiKey))
    throw new Error("Invalid Swello API configuration.");
  const timeoutMs = config.timeoutMs ?? 10_000;
  const maxPages = config.maxPages ?? 100;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30_000 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 1_000
  ) {
    throw new Error("Invalid Swello client bounds.");
  }
  return { apiKey: config.apiKey, timeoutMs, maxPages };
}

/**
 * ⛳ THE DISPATCH GATE — the MONEY seam. Null unless the admin kill switch is on
 * AND a credential is configured.
 *
 * `{ fresh: true }`, DELIBERATELY, and the only Swello gate that is. Everything
 * behind this call debits the creator's credits, takes an attempt lease, and
 * POSTs a creator's video to a third party: `authorizeSwelloSchedule`,
 * `claimAuthorizedSwelloSchedule`, `dispatchSwelloSchedule`,
 * `submitReadySwelloPost`, `recoverSwelloIntents`, the remote-cancellation
 * sends and the worker's intent recovery. `lib/site-settings.ts` caches for 30 s
 * PER PROCESS and the Railway worker is a separate process the admin PATCH's
 * `invalidateSettingsCache()` never reaches — so a cached read here means an
 * operator pulling the brake still watches up to 30 s of further posts go out
 * and be charged for. That is the precedent `getWiseAllSendsEnabled` set for
 * money seams, applied to this one.
 *
 * The cheap READ sweeps use {@link swelloSweepConfig} instead: they publish
 * nothing and move no money, so a 30 s tail of provider GETs does not justify a
 * database round trip inside every loop iteration.
 *
 * Dispatch is no longer "separately opt-in" from account import — there is ONE
 * switch now — but it is still separately FRESH.
 */
export async function swelloScheduleDispatchConfig(): Promise<SwelloConfig | null> {
  if (!(await getSwelloEnabled({ fresh: true }))) return null;
  return swelloConfig();
}

/**
 * The gate for the READ-ONLY sweeps: account import, receipt reconciliation,
 * status polling, metrics import, and the admin mapping screens that probe
 * them. Same switch, cached read (30 s TTL) — see the docblock above for why
 * these do not pay for freshness.
 */
export async function swelloSweepConfig(): Promise<SwelloConfig | null> {
  if (!(await getSwelloEnabled())) return null;
  return swelloConfig();
}

/** `swelloSweepConfig() !== null`, for the loop predicates that only need the
 * boolean. */
export async function swelloSweepEnabled(): Promise<boolean> {
  return (await swelloSweepConfig()) !== null;
}

/** SHADOW MODE credential. Deliberately NOT a key: shadow mode never reads
 * `SWELLO_API_KEY`, so a shadow request carries no secret to redact, log or
 * leak, and could not authenticate even if something tried to send it. */
export const SWELLO_SHADOW_CREDENTIAL = "shadow-mode-no-live-credential";

/** ⛳ THE ONE SWITCH THAT PUTS THIS PROCESS ON THE LIVE PROVIDER, by name, for
 * the refusal messages that have to say WHAT is on.
 *
 * This used to be a LIST (`SWELLO_LIVE_FLAGS`) of five env vars, and the list
 * existed because "shadow and live are mutually exclusive" had been written
 * against ONE of them: a box with dispatch off but the metrics sweep on was, by
 * that check, a legitimate shadow box making live provider calls. One switch
 * cannot disagree with itself, so the enumeration problem is gone by
 * construction rather than by a repository scan.
 *
 * `SWELLO_API_KEY` is a credential, not a switch, and is not part of this: the
 * switch decides whether shadow mode may run, the key never does, and shadow
 * mode never reads it either way. */
export const SWELLO_LIVE_SWITCH = "SiteSettings.swelloEnabled" as const;

/** Is this process on the live provider right now? Read FRESH: shadow mode is a
 * safety exclusion, and it must see a switch flipped on a second ago rather
 * than up to 30 s of a cached "off". */
export async function swelloLiveEnabled(): Promise<boolean> {
  return getSwelloEnabled({ fresh: true });
}

/** Shadow dispatch config (lib/swello/shadow-transport.ts). Null while the live
 * Swello switch is on: a system that is talking to the provider on any path
 * must never answer a send question with a shadow, and must never mint rows a
 * sweep will pick up. Never returns the live key, and never requires one. */
export async function swelloShadowDispatchConfig(): Promise<SwelloConfig | null> {
  if (await swelloLiveEnabled()) return null;
  return { apiKey: SWELLO_SHADOW_CREDENTIAL };
}
