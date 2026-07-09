/**
 * Scrape + transcribe a batch of Instagram reels and build a script playbook.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/scrape-viral-reel-playbook.ts
 */
import { mkdir, writeFile, readFile } from "fs/promises";
import { join } from "path";
import { execFile } from "child_process";
import { mkdtemp, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { fetchInstagramPostViaRapidApi } from "../lib/scrape/instagram-inspiration";
import { transcribeFromUrl } from "../lib/inspiration/transcribe";
import {
  downloadMediaBytes,
  transcribeBufferWithGroq,
} from "../lib/transcription";

const URLS = [
  "https://www.instagram.com/reel/DYxftUqyxKl/",
  "https://www.instagram.com/reel/Dabj0Sanbr2/",
  "https://www.instagram.com/reel/DaZKvmUE9ku/",
  "https://www.instagram.com/reel/DaYhi8HFZqz/",
  "https://www.instagram.com/reel/DZ-zXscFT-3/",
  "https://www.instagram.com/reel/DZ8cOjEkt_K/",
  "https://www.instagram.com/reel/DZ8OfOPCMxs/",
  "https://www.instagram.com/reel/DZ3g0dUDaKO/",
  "https://www.instagram.com/reel/DZ3S07KAXkQ/",
  "https://www.instagram.com/reel/DZ0SmsKDGb0/",
  "https://www.instagram.com/reel/DZyQEgij8aH/",
  "https://www.instagram.com/reel/DZyCX23CWXL/",
  "https://www.instagram.com/reel/DZx7fLbCuXf/",
  "https://www.instagram.com/reel/DZwIXwpj1Mv/",
  "https://www.instagram.com/reel/DZbgbSZFEdt/",
  "https://www.instagram.com/reel/DZbSrc4Daxa/",
  "https://www.instagram.com/reel/DZaphKmFMb6/",
  "https://www.instagram.com/reel/DZZG7Qojxu6/",
  "https://www.instagram.com/reel/DZQSxmIFAEM/",
  "https://www.instagram.com/reel/DZQBsICEVDC/",
  "https://www.instagram.com/reel/DZO0TVeGbvr/",
  "https://www.instagram.com/reel/DZITWyEiaxI/",
  "https://www.instagram.com/reel/DZGLr2FDzy8/",
  "https://www.instagram.com/reel/DZB08e_GVRO/",
  "https://www.instagram.com/reel/DZBiBDIiHOo/",
  "https://www.instagram.com/reel/DY_O_0WlLeo/",
  "https://www.instagram.com/reel/DY_BU08Gtj4/",
  "https://www.instagram.com/reel/DY-ly3sEfLy/",
  "https://www.instagram.com/reel/DY-YNpoDP_1/",
  "https://www.instagram.com/reel/DY3vez8DxY-/",
  "https://www.instagram.com/reel/DY2vztKikqr/",
  "https://www.instagram.com/reel/DY0l9mItLP4/",
  "https://www.instagram.com/reel/DYyXdxvtCzj/",
  "https://www.instagram.com/reel/DYx98r8NSq3/",
];

const CONCURRENCY = 2;
const RAPIDAPI_RETRIES = 3;
const RAPIDAPI_RETRY_MS = 2500;
const OUT_DIR = join(process.cwd(), "docs", "inspo");

interface ReelAnalysis {
  url: string;
  shortcode: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  caption: string | null;
  transcript: string | null;
  error: string | null;
  hook: string | null;
  beatOne: string | null;
  beatTwo: string | null;
  whyFunny: string[];
  formatTemplate: string;
}

function shortcodeFromUrl(url: string): string {
  const m = url.match(/\/reel\/([^/]+)/);
  return m?.[1] ?? url;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const TWIST_MARKERS =
  /\b(but|wait|actually|until|then|so when|plot twist|turns out|instead|meanwhile)\b/i;

function splitWouldYouRather(transcript: string): {
  hook: string;
  beatOne: string;
  beatTwo: string;
} {
  const orMatch = transcript.match(
    /\b(or would you rather|or a secretly|or would you rather date)\b/i,
  );
  if (orMatch?.index != null && orMatch.index > 0) {
    const beatOne = transcript.slice(0, orMatch.index).trim();
    const beatTwo = transcript.slice(orMatch.index).trim();
    const hook = beatOne.split(/(?<=[.!?])\s+/)[0] ?? beatOne.slice(0, 120);
    return { hook, beatOne, beatTwo };
  }
  const sentences = splitSentences(transcript);
  const hook = sentences[0] ?? transcript.slice(0, 80);
  let splitIdx = sentences.findIndex((s, i) => i > 0 && TWIST_MARKERS.test(s));
  if (splitIdx < 0) splitIdx = Math.max(1, Math.ceil(sentences.length * 0.45));
  return {
    hook,
    beatOne: sentences.slice(0, splitIdx).join(" ") || hook,
    beatTwo: sentences.slice(splitIdx).join(" ") || "",
  };
}

function analyzeTranscript(
  transcript: string | null,
  caption: string | null,
): Pick<
  ReelAnalysis,
  "hook" | "beatOne" | "beatTwo" | "whyFunny" | "formatTemplate"
> {
  if (!transcript?.trim()) {
    return {
      hook: caption?.split("\n")[0]?.slice(0, 120) ?? null,
      beatOne: null,
      beatTwo: null,
      whyFunny: [
        "Visual or caption-driven joke — transcript missing; study on-screen text and timing in the reel.",
      ],
      formatTemplate:
        "[On-screen hook] → [visual gag or text punchline] — replicate with a relatable scenario + sudden reveal.",
    };
  }

  const isWouldYouRather = /\bwould you rather\b/i.test(transcript);
  const { hook, beatOne, beatTwo } = isWouldYouRather
    ? splitWouldYouRather(transcript)
    : (() => {
        const sentences = splitSentences(transcript);
        const h = sentences[0] ?? transcript.slice(0, 80);
        let splitIdx = sentences.findIndex((s, i) => i > 0 && TWIST_MARKERS.test(s));
        if (splitIdx < 0) splitIdx = Math.max(1, Math.ceil(sentences.length * 0.45));
        return {
          hook: h,
          beatOne: sentences.slice(0, splitIdx).join(" ") || h,
          beatTwo: sentences.slice(splitIdx).join(" ") || "",
        };
      })();

  const whyFunny: string[] = [];

  if (isWouldYouRather) {
    whyFunny.push(
      "Franchise format: \"Would you rather date [archetype]…\" — viewer instantly knows it's a forced-choice dilemma (high completion rate).",
    );
    const archetypeMatch = beatOne.match(
      /(?:date|did|get)\s+(?:a\s+|this\s+)?(?:10\s*(?:out\s*of\s*10|-0-10)\s+)?(.+?)(?:,?\s+but\b)/i,
    );
    if (archetypeMatch) {
      whyFunny.push(
        `Archetype targeting: "${archetypeMatch[1].trim()}" — niche enough to tag friends, broad enough to recognize (ABG, goth, gamer, latina, etc.).`,
      );
    }
    const stereotypeCount = (beatOne.match(/,\s*(?:she|he|her|his|and)\b/gi) ?? []).length;
    if (stereotypeCount >= 2) {
      whyFunny.push(
        `Stereotype stacking (${stereotypeCount + 1} traits): music + food + behavior + cost — each line adds a new laugh before the pivot.`,
      );
    }
    if (/\b(bricked up|low-?key|broki|mi amor|gets you)\b/i.test(beatOne)) {
      whyFunny.push(
        "Beat 1 isn't all negative — one \"actually hot\" trait keeps both options tempting and fuels comment debate.",
      );
    }
    if (/\b(secretly freaky|shy academic|4\.0 GPA|energy drinks?)\b/i.test(beatTwo)) {
      whyFunny.push(
        "Fixed \"good\" option (secretly freaky shy academic baddie) creates series recognition — viewers know the template and wait for the product + punchline.",
      );
    }
    if (/\b(frasely|frazely|phrasely|phrasee|humanizer|ai detector|chadgbt|chaigpt)\b/i.test(transcript)) {
      whyFunny.push(
        "Product woven into the \"winning\" option as a benefit (essay humanizer) — ad feels like part of the joke, not a hard sell.",
      );
    }
    if (/\b(peg|toes?|lick|bark|furry|inverted fountain|detroit smash)\b/i.test(beatTwo)) {
      whyFunny.push(
        "Sexual/absurd final clause after wholesome academic setup — contrast is the punchline; end on the most shocking verb.",
      );
    }
  } else {
    if (beatOne && beatTwo) {
      whyFunny.push(
        "Two-beat structure: part 1 sets a normal/relatable frame; part 2 subverts it with a twist or escalation.",
      );
    }
    if (hook.length < 90) {
      whyFunny.push("Fast hook — stakes or scenario stated in the opening line before the viewer scrolls.");
    }
    if (/\b(i|my|me|when you|if you)\b/i.test(transcript)) {
      whyFunny.push("First-person relatability — viewer sees themselves in the setup.");
    }
  }

  const captionLine = caption?.split("\n").find((l) => l.trim() && !l.startsWith("#"));
  if (captionLine && /\b(send this|tag|choose|idk|lowkey|hard)\b/i.test(captionLine)) {
    whyFunny.push(
      `Share caption (\"${captionLine.trim()}\") — prompts DM tags and comment-section \"which would you pick?\"`,
    );
  }
  if (caption && /#studying|#college|#essays/i.test(caption)) {
    whyFunny.push(
      "Hashtags bridge comedy + student audience — reaches essay-stressed college demo without breaking the bit.",
    );
  }
  if (whyFunny.length === 0) {
    whyFunny.push(
      "Punchline lands on contrast between expectation (beat 1) and outcome (beat 2); keep both beats under ~15 seconds total.",
    );
  }

  const formatTemplate = isWouldYouRather
    ? `OPTION A: "Would you rather date [10/10 ARCHETYPE], but [stereotype 1], [stereotype 2], [stereotype 3], [one trait that's lowkey hot]…" → OPTION B: "Or the secretly freaky shy academic baddie (4.0 GPA, free energy drinks, [PRODUCT] for essays)… but [absurd sexual punchline]."`
    : beatTwo
      ? `"${hook.slice(0, 60)}${hook.length > 60 ? "…" : ""}" → [relatable setup] → [twist/payoff: ${beatTwo.slice(0, 80)}…]`
      : `[Hook] → [single escalating bit with callback to opening line]`;

  return { hook, beatOne, beatTwo: beatTwo || null, whyFunny, formatTemplate };
}

async function downloadViaYtDlp(postUrl: string): Promise<ArrayBuffer | null> {
  const candidates = ["yt-dlp", "/opt/homebrew/bin/yt-dlp", "/tmp/yt-dlp"];
  for (const binary of candidates) {
    let dir: string | null = null;
    try {
      dir = await mkdtemp(join(tmpdir(), "reel-transcribe-"));
      const outTemplate = join(dir, "media.%(ext)s");
      const ran = await new Promise<boolean>((resolve) => {
        execFile(
          binary,
          [
            "-o",
            outTemplate,
            "--no-playlist",
            "--no-warnings",
            "-f",
            "mp4/bestvideo*+bestaudio/best",
            "--merge-output-format",
            "mp4",
            postUrl,
          ],
          { timeout: 120_000 },
          (err) => resolve(!err),
        );
      });
      if (!ran) continue;
      const files = await readdir(dir);
      const media = files.find((f) => f.startsWith("media."));
      if (!media) continue;
      const buf = await readFile(join(dir, media));
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    } catch {
      // try next binary
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return null;
}

async function transcribeReel(
  postUrl: string,
  mediaUrl: string | null,
): Promise<string | null> {
  if (mediaUrl) {
    const viaUrl = await transcribeFromUrl(mediaUrl);
    if (viaUrl) return viaUrl;
    const bytes = await downloadMediaBytes(mediaUrl);
    if (bytes) {
      try {
        return await transcribeBufferWithGroq(bytes);
      } catch {
        // fall through
      }
    }
  }
  const bytes = await downloadViaYtDlp(postUrl);
  if (!bytes) return null;
  return transcribeBufferWithGroq(bytes);
}

async function fetchMetaWithRetry(url: string) {
  for (let attempt = 1; attempt <= RAPIDAPI_RETRIES; attempt++) {
    const meta = await fetchInstagramPostViaRapidApi(url);
    if (meta) return meta;
    if (attempt < RAPIDAPI_RETRIES) {
      await new Promise((r) => setTimeout(r, RAPIDAPI_RETRY_MS * attempt));
    }
  }
  return null;
}

async function processUrl(url: string): Promise<ReelAnalysis> {
  const shortcode = shortcodeFromUrl(url);
  console.log(`[${shortcode}] fetching…`);
  try {
    const meta = await fetchMetaWithRetry(url);
    let transcript: string | null = null;
    let caption: string | null = meta?.caption ?? null;
    let viewCount = meta?.viewCount ?? 0;
    let likeCount = meta?.likeCount ?? 0;
    let commentCount = meta?.commentCount ?? 0;
    let error: string | null = null;

    if (meta) {
      console.log(`[${shortcode}] transcribing (views=${meta.viewCount})…`);
      transcript = await transcribeReel(url, meta.mediaUrl);
      if (!transcript) error = "Transcription failed";
    } else {
      console.log(`[${shortcode}] RapidAPI failed — trying yt-dlp fallback…`);
      transcript = await transcribeReel(url, null);
      if (transcript) {
        error = null;
      } else {
        error = "RapidAPI returned no data and yt-dlp fallback failed";
      }
    }

    const analysis = analyzeTranscript(transcript, caption);

    return {
      url,
      shortcode,
      viewCount,
      likeCount,
      commentCount,
      caption,
      transcript,
      error,
      ...analysis,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[${shortcode}] error: ${msg}`);
    return {
      url,
      shortcode,
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      caption: null,
      transcript: null,
      error: msg,
      hook: null,
      beatOne: null,
      beatTwo: null,
      whyFunny: [],
      formatTemplate: "",
    };
  }
}

async function runPool<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return out;
}

function buildMarkdown(results: ReelAnalysis[]): string {
  const ok = results.filter((r) => r.transcript);
  const failed = results.filter((r) => !r.transcript);

  const lines: string[] = [
    "# Viral Reel Script Playbook",
    "",
    "> Auto-scraped transcripts + structural analysis for UGC comedy replication.",
    `> Generated ${new Date().toISOString().slice(0, 10)} — ${ok.length}/${results.length} transcripts captured.`,
    "",
    "## Master format — \"Would You Rather\" franchise (your viral series)",
    "",
    "Every hit in this batch uses the **same two-option forced choice**. The viewer hears",
    "\"Would you rather date…\" and instantly knows: Option A = exaggerated archetype,",
    "Option B = secretly freaky academic baddie + product + absurd punchline.",
    "",
    "### Beat 1 — The \"tempting nightmare\" archetype (5–12 sec)",
    "",
    "1. Open: `Would you rather date a 10 out of 10 [ARCHETYPE], but…`",
    "2. Stack **3–5 hyper-specific stereotypes** (pick from):",
    "   - **Music taste** (Sabrina Carpenter, Drake, Deftones, Bad Bunny, Morgan Wallen…)",
    "   - **Food/drink** (Starbucks, pho, barbecue, poutine, arepas…)",
    "   - **Behavior/cost** (tracks your location, $20 smoothies, drop a band/week…)",
    "   - **Culture/subculture** (sorority, rave, Valorant, maid cafe, furry con…)",
    "3. Include **one \"lowkey hot\" line** (\"gets you bricked up\", accent, \"mi amor\") so Option A isn't pure trash — drives comments.",
    "",
    "### Beat 2 — The \"secretly freaky academic\" + product + punchline (5–12 sec)",
    "",
    "1. Pivot: `Or would you rather date the secretly freaky shy academic baddie who…`",
    "2. **Fixed benefits** (repeat every video): 4.0 GPA, free energy drinks for study sessions.",
    "3. **Product plug** (natural, mid-sentence): uses [Frasely/Phrasee] to humanize essays / pass AI detectors.",
    "4. **Punchline clause** after \"but\": peg you every night / lick her toes / bark in furry costume / inverted fountain.",
    "   → End on the **most shocking verb**; don't explain.",
    "",
    "### Caption formula",
    "",
    "- Line 1: reaction or share CTA (`Send this to…`, `idk both sound hot`, `Lowkey hard to choose😭`)",
    "- Line 2: `#studying #college #essays #students #viral`",
    "",
    "### Why this series goes viral (10k–180k+ views)",
    "",
    "| Mechanism | What it does |",
    "|-----------|--------------|",
    "| **Forced choice** | Comments explode with \"obviously B\" / \"team A\" — algorithm boost |",
    "| **Archetype rotation** | New niche each video (ABG, goth, K-pop, Texan…) = fresh share targets |",
    "| **Series recognition** | Repeat academic-baddie template = subscribers wait for the punchline |",
    "| **Stereotype precision** | Specific references (Buc-ee's, Powell Library, Valorant) signal \"this is for me\" |",
    "| **Benign violation** | Academic wholesomeness → sexual absurdity = surprise laugh |",
    "| **Soft product integration** | Essay humanizer is a *benefit* of Option B, not an ad read |",
    "",
    "### Copy-paste script generator (give this + a concept to any writer/AI)",
    "",
    "```",
    "ARCHETYPE: [e.g. \"10/10 gym bro from Texas\"]",
    "OPTION A SETUP: Would you rather date a 10 out of 10 [ARCHETYPE], but [trait 1], [trait 2], [trait 3], and [one lowkey hot trait]?",
    "OPTION B PIVOT: Or would you rather date the secretly freaky shy academic baddie who has a 4.0 GPA, gives you free energy drinks for your study sessions, uses [PRODUCT] to humanize her essays so they pass AI detectors,",
    "PUNCHLINE: but she [most absurd sexual/degenerate request] every single night.",
    "CAPTION: [reaction — \"idk this one's tough\"] + study hashtags",
    "DELIVERY: Fast monotone read or escalating disbelief; single take; cut on last word.",
    "```",
    "",
    "### Archetypes already proven in this batch",
    "",
    "ABG/SoCal rave girl · blonde ASU sorority · Indian baddie · pilates girly · goth · gamer girl ·",
    "latina/Colombian/Vietnamese · anime waifu · Japanese idol · K-pop idol · furry · twink fanboy ·",
    "USC vs UCLA · Texan/southern · Canadian · freak-in-the-sheets · shock baddie",
    "",
    "## Aggregate stats",
    "",
  ];

  const withTwoBeats = ok.filter((r) => r.beatOne && r.beatTwo).length;
  const wyrCount = ok.filter((r) => r.transcript && /\bwould you rather\b/i.test(r.transcript)).length;
  const avgViews =
    ok.length > 0
      ? Math.round(ok.reduce((s, r) => s + r.viewCount, 0) / ok.length)
      : 0;
  const topViews = ok.length > 0 ? Math.max(...ok.map((r) => r.viewCount)) : 0;

  lines.push(
    `- **${ok.length}/${results.length}** transcripts captured`,
    `- **${wyrCount}/${ok.length}** use the \"Would you rather\" franchise format`,
    `- **${withTwoBeats}/${ok.length}** have a clean Option A → Option B split`,
    `- **Average views**: ${avgViews.toLocaleString()} | **Top**: ${topViews.toLocaleString()}`,
    `- **Payoff variants**: pegging (most common), toe-licking, furry bark, location-specific (inverted fountain)`,
    "",
    "---",
    "",
    "## Per-reel breakdown",
    "",
  );

  for (const r of results.sort((a, b) => b.viewCount - a.viewCount)) {
    lines.push(`### ${r.shortcode}`);
    lines.push("");
    lines.push(`- **URL**: ${r.url}`);
    lines.push(
      `- **Views**: ${r.viewCount.toLocaleString()} | **Likes**: ${r.likeCount.toLocaleString()} | **Comments**: ${r.commentCount.toLocaleString()}`,
    );
    if (r.error) lines.push(`- **Note**: ${r.error}`);
    lines.push("");
    if (r.caption) {
      lines.push("**Caption**");
      lines.push("");
      lines.push("```");
      lines.push(r.caption);
      lines.push("```");
      lines.push("");
    }
    if (r.transcript) {
      lines.push("**Transcript**");
      lines.push("");
      lines.push("```");
      lines.push(r.transcript);
      lines.push("```");
      lines.push("");
      lines.push("**Structure**");
      lines.push("");
      if (r.hook) lines.push(`- **Hook**: ${r.hook}`);
      if (r.beatOne) lines.push(`- **Beat 1 (setup)**: ${r.beatOne}`);
      if (r.beatTwo) lines.push(`- **Beat 2 (payoff)**: ${r.beatTwo}`);
      lines.push("");
      lines.push("**Why it's funny**");
      lines.push("");
      for (const w of r.whyFunny) lines.push(`- ${w}`);
      lines.push("");
      lines.push("**Replicate this format**");
      lines.push("");
      lines.push(`> ${r.formatTemplate}`);
    }
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  if (failed.length > 0) {
    lines.push("## Failed / missing transcripts");
    lines.push("");
    for (const r of failed) {
      lines.push(`- ${r.shortcode}: ${r.error ?? "unknown"} — ${r.url}`);
    }
  }

  return lines.join("\n");
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const jsonPath = join(OUT_DIR, "viral-reel-playbook.json");
  const mdPath = join(OUT_DIR, "viral-reel-playbook.md");

  if (process.argv.includes("--regen")) {
    const raw = await readFile(jsonPath, "utf8");
    const results = JSON.parse(raw) as ReelAnalysis[];
    await writeFile(mdPath, buildMarkdown(results), "utf8");
    const ok = results.filter((r) => r.transcript).length;
    console.log(`Regenerated: ${ok}/${results.length} transcripts → ${mdPath}`);
    return;
  }

  const results = await runPool(URLS, processUrl);
  await writeFile(jsonPath, JSON.stringify(results, null, 2), "utf8");
  await writeFile(mdPath, buildMarkdown(results), "utf8");
  const ok = results.filter((r) => r.transcript).length;
  console.log(`Done: ${ok}/${results.length} transcripts → ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
