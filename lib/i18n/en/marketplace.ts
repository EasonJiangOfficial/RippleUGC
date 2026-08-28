/**
 * ENGLISH — the `marketplace` namespace: the open job board an editor claims
 * work from, and the slide-out behind each card.
 *
 * OWNED BY GROUP 1 of the editor-translation split. Files in this namespace:
 *   components/editor/EditorMarketplaceBoard.tsx   (~167 strings)
 *   components/editor/EditorMarketplaceView.tsx    (~9)
 *   app/editor/marketplace/page.tsx                (0)
 *
 * ⛔ NEVER TRANSLATE: Ripple, Discord, PayPal, Instagram, TikTok, YouTube,
 * Drive, CapCut, Premiere Pro, After Effects, DaVinci Resolve, Final Cut Pro,
 * any `data-testid` value, and any string a test asserts verbatim (see
 * components/editor/__tests__/editor-marketplace-*.component.test.tsx).
 *
 * Phase 2 fills this. A flat Record<string, string>: dots are part of the KEY,
 * not a nesting level.
 */
import type { Namespace } from "../catalogue";

export const marketplace = {} satisfies Namespace;
