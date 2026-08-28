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

export function EditorLocaleProvider({ children }: { children: ReactNode }) {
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
  }, []);

  const setLocale = useCallback(async (next: Locale) => {
    const previous = locale;
    // Optimistic: a language selector that lags a round trip reads as broken.
    setLocaleState(next);
    writeSeed(next);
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
  }, [locale]);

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
 * This is the whole RTL mechanism: one wrapper whose `dir` comes off the
 * locale record. `dir` is an INHERITED HTML attribute, so every descendant
 * flips with it and no component below needs to know a thing. Tailwind's
 * logical properties (`ms-*`, `me-*`, `ps-*`, `text-start`) follow it for
 * free; the physical ones (`ml-*`, `left-*`) do not, which is why the phase-1
 * report calls out what is NOT covered.
 *
 * ⛔ IT CANNOT BE `<html dir>`. That tag is rendered by app/layout.tsx, the
 * ROOT server layout, which has no idea whether the request is for /editor or
 * for a creator page, and must never flip the whole product because one editor
 * reads Urdu.
 *
 * ⚠️ WHAT ESCAPES IT: anything rendered through a React PORTAL lands on
 * `document.body`, OUTSIDE this subtree, and stays left to right — modals,
 * toasts and popovers. Those need their own `dir`, per component, and none of
 * them is in phase 1's scope.
 */
export function EditorDirection({ children }: { children: ReactNode }) {
  const { dir } = useEditorLocale();
  return (
    <div dir={dir} className="contents">
      {children}
    </div>
  );
}
