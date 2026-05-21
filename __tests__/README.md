# Auto-Poster Test Suite

## Setup

Install test dependencies:

```bash
npm install -D vitest @vitest/coverage-v8
```

## Running Tests

```bash
# Run all tests
npx vitest

# Run tests in watch mode (default)
npx vitest

# Run tests once (CI mode)
npx vitest run

# Run a specific test file
npx vitest lib/__tests__/rate-limit.test.ts

# Run with coverage report
npx vitest --coverage
```

## Naming Convention

- Test files live alongside source code in `__tests__/` directories
- File pattern: `<module-name>.test.ts`
- All test files are matched by the glob `**/__tests__/**/*.test.ts`

## Test Coverage

| Test File | What It Covers |
|-----------|---------------|
| `lib/__tests__/scheduling-validation.test.ts` | Zod schema for post creation, ISO 8601 validation, future-time checks, hashtag limits |
| `lib/__tests__/token-encryption.test.ts` | AES-256-GCM encrypt/decrypt roundtrip, tampered ciphertext detection, wrong key rejection |
| `app/api/__tests__/posts-validation.test.ts` | Full Zod schema validation for POST /api/posts — required fields, format checks, edge cases |
| `lib/__tests__/rate-limit.test.ts` | In-memory rate limiter: window enforcement, N+1 rejection, window expiry, independent keys, IP extraction |
| `lib/__tests__/finance-calculations.test.ts` | Earnings calculation: base pay, view tier bonuses (replace not add), boundary matching, edge cases |
| `worker/__tests__/worker-guards.test.ts` | Publish worker status guards: CANCELLED/PENDING_APPROVAL/REJECTED skip, target idempotency, final status, caption assembly |

## Architecture

- **No real database** — Prisma is not required. Tests extract pure logic or mirror it.
- **No env vars needed** — Tests that need encryption keys set them via `process.env` before importing.
- **Each test is independent** — No shared mutable state between tests. Rate limiter tests use `vi.resetModules()` for fresh module state.
- **Fake timers** — Rate limiter tests use `vi.useFakeTimers()` to test window expiry without real delays.
