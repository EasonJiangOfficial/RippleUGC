/**
 * ONE metered Looter2 /post call — confirm the `owner` wire shape only.
 * Deliberately imports NOTHING from lib/ (the budget gate opens a Redis
 * connection that hangs off-network). Touches no database. Delete after use.
 */
import "dotenv/config";

const HOST = "instagram-looter2.p.rapidapi.com";

async function main() {
  const url = process.argv[2];
  const key = process.env.RAPIDAPI_KEY;
  if (!url) throw new Error("usage: zz-probe-post-owner.ts <postUrl>");
  if (!key) throw new Error("RAPIDAPI_KEY not set");
  console.log("probing (ONE call):", url);

  const res = await fetch(
    `https://${HOST}/post?url=${encodeURIComponent(url)}`,
    { headers: { "x-rapidapi-key": key, "x-rapidapi-host": HOST } },
  );
  console.log("http status:", res.status);
  const p = (await res.json()) as Record<string, unknown>;
  console.log("top-level keys:", Object.keys(p).sort().join(","));
  console.log("status field:", JSON.stringify(p.status));
  console.log("errorMessage:", JSON.stringify(p.errorMessage));
  console.log("shortcode:", JSON.stringify(p.shortcode));
  console.log("id (media pk):", JSON.stringify(p.id));

  const owner = p.owner as Record<string, unknown> | undefined;
  console.log("owner present:", Boolean(owner));
  if (owner) {
    console.log("owner keys:", Object.keys(owner).sort().join(","));
    console.log("owner.username :", JSON.stringify(owner.username));
    console.log("owner.full_name:", JSON.stringify(owner.full_name));
    console.log("owner.id       :", JSON.stringify(owner.id));
    console.log(
      "owner.profile_pic_url present:",
      Boolean(owner.profile_pic_url),
    );
    const ef = owner.edge_followed_by as { count?: number } | undefined;
    console.log("owner.edge_followed_by.count:", ef?.count);
    console.log("owner.is_private:", owner.is_private);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("PROBE ERROR:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
