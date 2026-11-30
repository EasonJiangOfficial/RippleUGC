import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
const c = await p.$queryRawUnsafe(`
SELECT state, count(*)::int AS n
FROM pg_stat_activity WHERE datname = current_database()
GROUP BY state ORDER BY n DESC;`);
console.log("=== connections by state ==="); console.table(c);
const m = await p.$queryRawUnsafe(`SELECT setting::int AS max_connections FROM pg_settings WHERE name='max_connections';`);
const t = await p.$queryRawUnsafe(`SELECT count(*)::int AS total FROM pg_stat_activity;`);
console.log("max_connections:", m[0].max_connections, " total_now:", t[0].total);
const w = await p.$queryRawUnsafe(`
SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type='Client' AND state='idle in transaction';`);
console.log("idle-in-transaction:", w[0].waiting);
await p.$disconnect();
