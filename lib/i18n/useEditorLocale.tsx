"use client";

/**
 * lib/i18n/useEditorLocale.tsx — THE CLIENT SIDE OF THE EDITOR'S LANGUAGE.
 *
 * `EditorLocaleProvider` is mounted ONCE, by app/editor/layout.tsx, around the
 * whole /editor subtree. Everything under it calls `useEditorT("<namespace>")`
 * and gets a `t` already bound to the reader's language.
 *
 * ═══ WHY A PROVIDER AND NOT A FETCH PER COMPONENT ══════════════════════════
 * Forty components each fetching the same preference is forty requests and
 * forty different moments at which the page changes language. One fetch, one
 * value, one re-render.
 *
 * ═══ WHY IT SEEDS FROM localStorage ════════════════════════════════════════
 * The DATABASE is the source of truth and always wins on arrival. But the
 * fetch takes a round trip, and for Urdu the page would paint left-to-right
 * and then flip — a visible layout jump on every load, not a subtle flicker.
 * The seed is the last value this browser confirmed, so a reload paints the
 * right direction immediately. Every access is wrapped: a private window, a
 * browser with site data blocked, or SSR all throw or return null here, and
 * all three must resolve to English rather than to an exception.
 *
 * ═══ NO SESSION TOKEN CHANGES ══════════════════════════════════════════════
 * Carrying the locale on the NextAuth JWT was the other option and was
 * rejected: lib/auth.ts's callbacks are shared by every surface in the
 * product, the token has a 24h life so a language change would not take effect
 * until re-login, and this is a scoped editor feature. A fetch is cheaper to
 * own than a claim on everybody's token.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { DirectionProvider } from "@radix-ui/react-direction";
import {
  DEFAULT_LOCALE,
  LOCALES,
  toLocale,
  type CountryCode,
  type Locale,
} from "./locales";
import { translatorFor, type Translator } from "./catalogue";
import type { NamespaceName } from "./en";

/** Where this browser remembers the last confirmed language. */
const STORAGE_KEY = "ripple.editor.locale";

function readSeed(): Locale {
  try {
    return toLocale(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_LOCALE;
  }
}

function writeSeed(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // A viewer who blocks site data still gets the right language, just after
    // the fetch instead of before it. Never a thrown render.
  }
}

interface EditorLocaleValue {
  locale: Locale;
  dir: "ltr" | "rtl";
  /** The country on file, or null when the editor was never asked. */
  country: CountryCode | null;
  /** True until the server's answer has arrived. The seed renders meanwhile. */
  loading: boolean;
  /** Persists, then applies. Resolves false when the write was refused. */
  setLocale: (next: Locale) => Promise<boolean>;
}

const EditorLocaleContext = createContext<EditorLocaleValue>({
  locale: DEFAULT_LOCALE,
  dir: "ltr",
  country: null,
  loading: false,
  setLocale: async () => false,
});

/**
 * ═══ `persist={false}` — THE APPLICANT, WHO HAS NO ACCOUNT YET ═════════════
 * `/become-editor` is read by somebody who is not an editor and has no
 * `User.editorLocale` to read or write. `/api/editor/locale` is behind the
 * editor gate (middleware.ts refuses `/api/editor*` without a seat), so the
 * GET would 403 and the PATCH would 403-then-ROLL-BACK, which is a selector
 * that visibly snaps back to English the moment you use it.
 *
 * So that page mounts the provider with `persist={false}`: localStorage is the
 * whole store. It is the SAME key the workspace seeds from, so the language an
 * applicant picks on the form is still their language on the first editor page
 * they ever load, and it survives the submit and any reload in between. The
 * database still wins the moment there IS an account: the workspace's own
 * provider fetches on mount and overwrites the seed.
 *
 * ⛔ NOT a second locale mechanism. One provider, one context, one storage key,
 * one setter. The flag only says whether a server round trip is possible.
 */
export function EditorLocaleProvider({
  children,
  persist = true,
}: {
  children: ReactNode;
  persist?: boolean;
}) {
  // Starts at English on the server and on the first client paint, then jumps
  // to the seed in an effect. Reading localStorage during render would make
  // the server and client markup disagree, which React treats as an error.
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE);
  const [country, setCountry] = useState<CountryCode | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLocaleState(readSeed());
  }, []);

  useEffect(() => {
    let active = true;
    // No account, no server value to wait for: the seed IS the answer, so
    // `loading` must clear or the selector stays disabled forever.
    if (!persist) {
      setLoading(false);
      return () => {
        active = false;
      };
    }
    fetch("/api/editor/locale")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { locale?: unknown; country?: unknown } | null) => {
        if (!active || !d) return;
        // NULL on the server means "never chose", and the fallback for that is
        // English. `toLocale` already says so, so no branch is needed here.
        const resolved = toLocale(d.locale);
        setLocaleState(resolved);
        writeSeed(resolved);
        setCountry(
          typeof d.country === "string" ? (d.country as CountryCode) : null,
        );
      })
      .catch(() => {
        // A failed read leaves the seed in place. An editor who is offline
        // keeps reading their own language rather than being switched to
        // English by a network blip.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [persist]);

  const setLocale = useCallback(async (next: Locale) => {
    const previous = locale;
    // Optimistic: a language selector that lags a round trip reads as broken.
    setLocaleState(next);
    writeSeed(next);
    // localStorage IS the store here, and it has already been written. There
    // is nothing that can fail, so nothing to roll back.
    if (!persist) return true;
    try {
      const res = await fetch("/api/editor/locale", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale: next }),
      });
      if (!res.ok) {
        setLocaleState(previous);
        writeSeed(previous);
        return false;
      }
      return true;
    } catch {
      setLocaleState(previous);
      writeSeed(previous);
      return false;
    }
    // `locale` is read for the rollback value, so it belongs in the deps.
  }, [locale, persist]);

  const value = useMemo<EditorLocaleValue>(
    () => ({
      locale,
      dir: LOCALES[locale].dir,
      country,
      loading,
      setLocale,
    }),
    [locale, country, loading, setLocale],
  );

  return (
    <EditorLocaleContext.Provider value={value}>
      {children}
    </EditorLocaleContext.Provider>
  );
}

/** The reader's language, its direction, and the setter. */
export function useEditorLocale(): EditorLocaleValue {
  return useContext(EditorLocaleContext);
}

/**
 * THE ONE HOOK EVERY EDITOR COMPONENT CALLS.
 *
 *   const t = useEditorT("jobs");
 *   <p>{t("deliver.cta")}</p>
 *   <p>{t("queue.waiting", { count: 3 })}</p>
 *
 * Outside the provider it returns an English translator rather than throwing:
 * several of these components are ALSO mounted on creator surfaces, and a
 * shared component must not crash the page that is not the editor's.
 */
export function useEditorT<N extends NamespaceName>(
  namespace: N,
): Translator<N> {
  const { locale } = useContext(EditorLocaleContext);
  return useMemo(() => translatorFor(locale, namespace), [locale, namespace]);
}

/**
 * ⚠️ URDU IS RIGHT TO LEFT, AND NOBODY ASKED FOR THAT — IT JUST IS.
 *
 * Three mechanisms, because one is not enough:
 *
 *  1. THE SUBTREE. `<div dir className="contents">` around the workspace.
 *     `dir` is an INHERITED HTML attribute, so every descendant flips with it
 *     and no component below needs to know a thing. Tailwind's logical
 *     utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`,
 *     `text-start`, `border-s-*`) follow it for free. `display: contents`
 *     means the wrapper adds no box of its own, so it cannot disturb the
 *     shell's grid. It renders on the SERVER pass, so the first paint is
 *     already the right way round.
 *
 *  2. THE DOCUMENT. `useEffect` below sets `dir`, `lang` and `.locale-ur` on
 *     `<html>` while an editor page is mounted, and puts them back on unmount.
 *
 * ═══ WHY (2) EXISTS: PORTALS ═══════════════════════════════════════════════
 * Anything rendered through a React PORTAL lands on `document.body`, OUTSIDE
 * the subtree in (1), and so it never inherits that `dir`. That is not a
 * corner case here — it is every modal (`components/ui/Modal.tsx`), every
 * slide-out (`components/ui/SlideoutPanel.tsx`), and the whole Radix surface
 * the editor screens are built from: `dialog`, `alert-dialog`, `sheet`,
 * `popover`, `select`, `dropdown-menu`, `tooltip`, plus Sonner toasts. An
 * editor reading Urdu would get a mirrored page and left-to-right dialogs.
 *
 * ⚠️ RADIX DOES NOT READ EITHER ONE. Every Radix primitive (`select`,
 * `dialog`, `popover`, `dropdown-menu`, `tooltip`, ...) takes its direction
 * ONLY from a `<DirectionProvider>`, and with none mounted it writes an
 * explicit `dir="ltr"` on its own trigger and portalled content, which beats
 * both the inherited subtree `dir` and `<html dir>`. So (3):
 *
 *  3. RADIX. ONE `<DirectionProvider dir>` here, fed by the same locale. It is
 *     React context, so it reaches through portals, and it covers every Radix
 *     primitive under an editor page, including ones not written yet. No
 *     per-component `dir` prop and no per-component provider.
 *
 * ⛔ AND IT IS STILL NOT `<html dir>` IN THE MARKUP. app/layout.tsx is the
 * ROOT SERVER layout; it does not know whether the request is for /editor or
 * for a creator page, and must never flip the whole product because one editor
 * reads Urdu. This is a CLIENT effect scoped to the /editor subtree: it exists
 * only while an editor page is mounted and reverts the moment it is not, so
 * the attribute is never left on a surface that did not ask for it.
 *
 * ⚠️ THE CLEANUP RESTORES, IT DOES NOT CLEAR. It captures whatever `<html>`
 * carried on the way in and writes exactly that back. Assuming `ltr`/`en`
 * would be this same bug pointed the other way if the root layout ever starts
 * localising itself.
 */
export function EditorDirection({ children }: { children: ReactNode }) {
  const { dir, locale } = useEditorLocale();

  useEffect(() => {
    const html = document.documentElement;
    const priorDir = html.getAttribute("dir");
    const priorLang = html.getAttribute("lang");
    const hadUrduFont = html.classList.contains(URDU_FONT_CLASS);

    html.setAttribute("dir", dir);
    html.setAttribute("lang", locale);
    // The Nastaliq face and its leading (app/globals.css). Class, not the
    // `dir` attribute: Urdu is the only one of the five that wants this face,
    // and a future RTL locale would not necessarily want it either.
    html.classList.toggle(URDU_FONT_CLASS, locale === "ur");

    return () => {
      if (priorDir === null) html.removeAttribute("dir");
      else html.setAttribute("dir", priorDir);
      if (priorLang === null) html.removeAttribute("lang");
      else html.setAttribute("lang", priorLang);
      html.classList.toggle(URDU_FONT_CLASS, hadUrduFont);
    };
  }, [dir, locale]);

  return (
    <DirectionProvider dir={dir}>
      <div dir={dir} className="contents">
        {children}
      </div>
    </DirectionProvider>
  );
}

/**
 * The hook into `app/globals.css`. Exported so the guard test asserts the
 * SAME string the stylesheet defines, rather than two copies drifting apart.
 */
export const URDU_FONT_CLASS = "locale-ur";
