#!/usr/bin/env python3
"""Replay ONLY on the owned disposable Docker DB after fresh migrate deploy."""
import json
from pathlib import Path
import subprocess

CONTAINER = "ripple-facebook-test-db"
DATABASE = "ripple_warmup_cleanup_test"
ROOT = Path(__file__).resolve().parents[1]
SQL = (ROOT / "docs/deferred/warmup-cleanup-reviewed.sql").read_text()
MARKER = "SET ripple.warmup_cleanup_reviewed = '8c6d4cc0e3e91a7ed6ffe99843597674ce901460';\n"
TABLES = ['VaWarmupTask', 'WarmupTask', 'WarmupEntitlement', 'VaTrendAlert']

ports = json.loads(subprocess.check_output(["docker", "inspect", "--format", "{{json .NetworkSettings.Ports}}", CONTAINER], text=True))
assert any(p["HostPort"] == "5435" for p in ports.get("5432/tcp", [])), "Unexpected test container"

def run(sql, expected_error=None):
    result = subprocess.run(["docker", "exec", "-i", CONTAINER, "psql", "-U", "ripple_test", "-d", DATABASE, "-At", "-v", "ON_ERROR_STOP=1"], input=sql, text=True, capture_output=True)
    if expected_error:
        assert result.returncode != 0 and expected_error in result.stderr, result.stderr
    else:
        assert result.returncode == 0, result.stderr
    return result.stdout.strip()

def assert_tables_present():
    for table in TABLES:
        assert run(f"SELECT to_regclass('public.\"{table}\"') IS NOT NULL") == "t"

assert_tables_present()
run(SQL, "requires the reviewed deployment marker")
assert_tables_present()
run('INSERT INTO "User" (id,email,"updatedAt") VALUES (\'warmup-cleanup-fixture\',\'warmup-cleanup@example.invalid\',now());')
run('INSERT INTO "WarmupEntitlement" (id,"brandId","updatedAt") VALUES (\'warmup-entitlement-fixture\',\'warmup-cleanup-fixture\',now());')
run(MARKER + SQL, "is no longer empty")
assert_tables_present()
run('DELETE FROM "WarmupEntitlement" WHERE id=\'warmup-entitlement-fixture\';')
run('INSERT INTO "ConnectedAccount" (id,"userId",platform,"platformUserId",username,"accessToken","updatedAt") VALUES (\'warmup-account-fixture\',\'warmup-cleanup-fixture\',\'INSTAGRAM\',\'test-fixture\',\'test-fixture\',\'\',now());')
run('INSERT INTO "ScheduledPost" (id,"userId",description,"scheduledAt","updatedAt") VALUES (\'warmup-post-fixture\',\'warmup-cleanup-fixture\',\'fixture\',now(),now());')
for table, column in [('ConnectedAccount','autoWarmup'), ('ScheduledPost','recordWarmup'), ('ScheduledPost','warmupScheduled')]:
    run(f'UPDATE "{table}" SET "{column}"=true;')
    run(MARKER + SQL, "flag")
    assert_tables_present()
    run(f'UPDATE "{table}" SET "{column}"=false;')
# Unknown dependencies abort instead of CASCADE deleting unrelated structure.
run('CREATE TABLE warmup_cleanup_dependency (id text REFERENCES "WarmupEntitlement"(id));')
run(MARKER + SQL, "depend on it")
assert_tables_present()
run('DROP TABLE warmup_cleanup_dependency;')
run(MARKER + SQL)
run(MARKER + SQL)  # Safe replay after a successful full commit.
for table in TABLES:
    assert run(f"SELECT to_regclass('public.\"{table}\"') IS NULL") == 't'
assert run("SELECT to_regtype('public.\"WarmupTaskStatus\"') IS NULL") == 't'
assert run("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND (table_name='ConnectedAccount' AND column_name='autoWarmup' OR table_name='ScheduledPost' AND column_name IN ('recordWarmup','warmupScheduled'))") == '0'
for table in ['VaAssignment','VaProfile','EngagementSession','EngagementAction']:
    assert run(f"SELECT to_regclass('public.\"{table}\"') IS NOT NULL") == 't'
assert run('SELECT count(*) FROM "ScheduledPost" WHERE id=\'warmup-post-fixture\'') == '1'
assert run('SELECT count(*) FROM "ConnectedAccount" WHERE id=\'warmup-account-fixture\'') == '1'
print('PASS: review guard, nonempty refusal, all 3 active flags, dependency rollback, full apply, replay, preserved unrelated tables and parent rows')
