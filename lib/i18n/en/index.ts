/**
 * THE ENGLISH CATALOGUE — the source of truth for every editor-surface string.
 *
 * ⚠️ THIS FILE IS FINISHED. Phase 2 edits the four namespace files it imports
 * and nothing here: the four groups are disjoint BY FILE so four agents can run
 * at once without touching one another's work, and that guarantee dies the
 * moment two of them have to edit this index.
 *
 * Adding a FIFTH namespace is the one reason to open it.
 */
import { marketplace } from "./marketplace";
import { jobs } from "./jobs";
import { earnings } from "./earnings";
import { workspace } from "./workspace";

export const en = { marketplace, jobs, earnings, workspace };

/** The namespace names, as a type. */
export type NamespaceName = keyof typeof en;

export const NAMESPACE_NAMES = Object.keys(en) as NamespaceName[];
