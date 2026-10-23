# Offline process boundary tests

The full-suite verdict/ownership and portfolio untrusted-build regressions execute real Bash, npm, and Node children. A Node preload cannot protect Bash grandchildren, and the portfolio test must prove that its child has no database credentials. These tests use the QA guard's existing, restricted `docker inspect` / `docker exec` support. The parent still runs through `qa.sh`; no preload, child allowlist, or production guard is changed.

## One-time coordinator setup

Provision outside the sealed checkout. Image downloads are not allowed inside QA. Use this exact pinned image, not a moving tag. Do not reuse another QA service container.

```sh
docker pull node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
docker run -d --name ripple-qa-boundary-20260913 \
  --network none --user 1000:1000 --cap-drop ALL \
  --security-opt no-new-privileges --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
  --memory 512m --cpus 1 --pids-limit 64 \
  node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 \
  node -e 'setInterval(() => {}, 3600000)'
```

No mounts, ports, host namespaces, credentials, or environment-file flags. The pinned image includes Node 22.23.2, npm 10.9.8, and Bash. Setup is an explicit coordinator action, never automatic test setup. A missing or unsafe container fails the tests; there is no skip or fallback.

## Run

From the actual checkout, with its own `.env.qa` and dependencies:

```sh
QA_LANE=qa_fixture_gate scripts/qa/infra/qa.sh vitest \
  __tests__/helpers/offline-boundary.test.ts \
  __tests__/fullsuite-canary-guard.test.ts \
  __tests__/fullsuite-lock-ownership.test.ts \
  __tests__/worker/portfolio-untrusted-build.test.ts
```

The helper verifies image, running state, UID, environment-key allowlist, network `none`, no mounts, read-only root, capabilities, privilege restrictions, scratch and resource limits before each command. It copies only the real `scripts/fullsuite.sh` bytes and synthetic test fixtures through stdin into unique container scratch directories. Nothing mounts the repository or Docker socket. The portfolio child receives exactly the environment returned by the production filter, through `env -i` **inside the offline container**, so its credential-absence assertion remains meaningful. The host parent guard is never unset. Tests preserve real exit codes and read actual output files. The boundary regression also proves a TEST-NET socket cannot connect and the parent guard stays installed.

The coordinator owns the container lifecycle and must keep it running through the release gate. After all dependent checks finish:

```sh
docker stop ripple-qa-boundary-20260913
docker rm ripple-qa-boundary-20260913
```

This is a test harness, not a production portfolio sandbox. Network isolation is enforced by Docker, and the local Docker daemon/operator remains trusted. The helper does not manage containers or expand the QA guard.
