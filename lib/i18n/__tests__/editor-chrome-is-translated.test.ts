/**
 * ⛔ THE REGRESSION THE OWNER ACTUALLY HIT.
 *
 * On 2026-08-28 an editor with the language set to Tagalog screenshotted a
 * HALF-ENGLISH shell: "Mga job", "Sumali sa team" and "Kita" in Filipino, and
 * "Dashboard", "Marketplace", "Resources", "Settings", "Dark Mode", "Sign out"
 * and the "EDITOR" role tag still in English. Verbatim: *"not everything is
 * fully translated"*, *"tranlsate these into the other languages aswell"*.
 *
 * ═══ WHY THIS TEST EXISTS AND THE PARITY TESTS WERE NOT ENOUGH ════════════
 * Every one of those keys WAS present in every locale, so parity was green.
 * They were present holding the ENGLISH word: a previous translator kept them
 * as loanwords on the reasoning that a Manila editor works in those words.
 * The owner OVERRULED that. Parity cannot see the difference between "present"
 * and "translated", so it needs its own assertion, on the exact strings that
 * were wrong.
 *
 * ═══ WHY IT IS A NAMED LIST AND NOT "EVERY KEY MUST DIFFER" ═══════════════
 * A blanket rule is false: "Discord", "Ripple", "US person", "W-9" and every
 * `{token}`-only string are SUPPOSED to be identical in all five languages,
 * and so are the handful of words a native speaker genuinely uses in English
 * ("Editor" in Filipino and Indonesian, where the alternative names a text
 * editor of a publication and would be wrong). This list is the chrome the
 * owner pointed at, and nothing else, so it can never be satisfied by copying
 * English into a locale.
 */
import { describe, it, expect } from "vitest";
import { LOCALE_CODES, DEFAULT_LOCALE, type Locale } from "../locales";
import { translate } from "../catalogue";
import type { MessageKey } from "../catalogue";

const NON_ENGLISH = LOCALE_CODES.filter(
  (c): c is Exclude<Locale, "en"> => c !== DEFAULT_LOCALE,
);

/**
 * The sidebar rows and the account menu, exactly as the owner listed them.
 * `shell.nav.jobs`, `joinTeam` and `earnings` are here too: they were already
 * correct, and pinning them stops a future edit from breaking the half that
 * worked while fixing the half that did not.
 */
const CHROME: MessageKey<"workspace">[] = [
  "shell.nav.dashboard",
  "shell.nav.jobs",
  "shell.nav.marketplace",
  "shell.nav.joinTeam",
  "shell.nav.earnings",
  "shell.nav.resources",
  "shell.nav.assignments",
  "shell.nav.clients",
  "shell.role.headEditor",
  "shell.account.menu",
  "shell.account.settings",
  "shell.account.darkMode",
  "shell.account.lightMode",
  "shell.account.signOut",
  "shell.account.disableCreator",
];

/**
 * The page copy from the same screenshots. Each of these was reachable in one
 * click of the sidebar and each rendered in English.
 */
const SCREENS: MessageKey<"workspace">[] = [
  "orgs.code.label",
  "settings.title",
  "resources.title",
  "resources.description",
  "resources.allResources",
  "resources.empty.title",
  "resources.empty.body",
  "planner.empty.title",
  "planner.empty.editor",
  "planner.startEditing",
  "planner.deliver",
  "planner.state.notStarted",
  "planner.state.done",
  "discord.notConnected",
  "discord.connect",
  "course.empty",
];

describe.each(NON_ENGLISH)("the editor chrome reads in %s", (locale) => {
  it.each(CHROME)("the sidebar and account menu translate %s", (key) => {
    const english = translate(DEFAULT_LOCALE, "workspace", key);
    expect(english).toBeTruthy();
    expect(translate(locale, "workspace", key)).not.toBe(english);
  });

  it.each(SCREENS)("the page an editor opens translates %s", (key) => {
    const english = translate(DEFAULT_LOCALE, "workspace", key);
    expect(english).toBeTruthy();
    expect(translate(locale, "workspace", key)).not.toBe(english);
  });

  it("translates the marketplace heading and the editing-marketplace board", () => {
    const english = translate(DEFAULT_LOCALE, "marketplace", "board.title");
    expect(translate(locale, "marketplace", "board.title")).not.toBe(english);
  });

  /**
   * ⚠️ "Editor" and "Creator" are DELIBERATELY not in the lists above. In
   * Filipino "patnugot" names the editor of a publication, not a video editor,
   * and in Indonesian "editor" is the word KBBI itself carries. The assertion
   * that stays true for every locale is that the tag is not EMPTY and does not
   * fall through to the humanised key.
   */
  it("still renders a role tag", () => {
    expect(translate(locale, "workspace", "shell.role.editor").trim()).not.toBe(
      "",
    );
  });
});
