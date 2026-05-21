/**
 * Brief loader.
 *
 * The scaffold ships with `src/data/brief.sample.json` so it builds standalone
 * (`npm install && npm run build`). When the /ugc-portfolio-maker skill
 * generates a real portfolio it overwrites that file with the creator's actual
 * `brief.json` content (the worker passes `brief.json` in the workdir; the
 * skill copies it to `src/data/brief.sample.json` or imports it directly).
 *
 * Components import `loadBrief()` so there is exactly one place that resolves
 * the brief — the skill never has to touch component code to swap data.
 */
import type { PortfolioBrief } from "./types";
import sample from "../data/brief.sample.json";

/**
 * Return the portfolio brief used to build the site.
 *
 * SKILL CONTRACT: replace the contents of `src/data/brief.sample.json` with
 * the real `brief.json`. Do NOT change this function — keep the single import
 * point so component contracts stay fixed.
 */
export function loadBrief(): PortfolioBrief {
  return sample as PortfolioBrief;
}
