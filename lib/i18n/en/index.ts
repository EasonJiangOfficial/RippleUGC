/**
 * THE ENGLISH CATALOGUE — the source of truth for every editor-surface string.
 *
 * ⚠️ THIS FILE IS FINISHED. Phase 2 edits the four namespace files it imports
 * and nothing here: the four groups are disjoint BY FILE so four agents can run
 * at once without touching one another's work, and that guarantee dies the
 * moment two of them have to edit this index.
 *
 * Adding a namespace is the one reason to open it, and 2026-08-31 was such a
 * day: `landing` joined the four editor namespaces.
 */
import { marketplace } from "./marketplace";
import { jobs } from "./jobs";
import { earnings } from "./earnings";
import { workspace } from "./workspace";
/**
 * ⚠️ THE FIFTH NAMESPACE, ADDED 2026-08-31, AND THE FIRST THAT IS NOT THE
 * EDITOR. The landing page is a MARKETING surface; the owner asked for a
 * language selector on it that actually translates the page, which widened a
 * boundary lib/i18n/locales.ts used to state as "ONE confined surface". It is
 * a namespace, not a second mechanism.
 */
import { landing } from "./landing";

export const en = { marketplace, jobs, earnings, workspace, landing };

/** The namespace names, as a type. */
export type NamespaceName = keyof typeof en;

export const NAMESPACE_NAMES = Object.keys(en) as NamespaceName[];
