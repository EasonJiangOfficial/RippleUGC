VERDICT: FIX

1. [SHOULD-FIX] `app/brand/creators/[id]/page.tsx:429` mounts `CreatorMemberOpsCard` without the available `readOnly` state. Its to-do, goal, and info panes still render mutation controls, while impersonation middleware rejects their POST/PATCH/DELETE requests. Thread `readOnly` through the shared card and both page call sites, disabling or hiding those controls.

2. [SHOULD-FIX] `app/api/brand/creators/[id]/info/route.ts:24`, `todos/route.ts:21`, and `todos/[todoId]/route.ts:17` add near-verbatim forks of the community handlers. This recreates the parity-drift risk the branch is intended to eliminate. Keep thin route-specific auth wrappers, but share validation and scoped CRUD logic. The new info route also unnecessarily copies the legacy `discordDigestEnabled` mutation despite having no legacy clients and an existing dedicated digest endpoint.

3. [NIT] `app/community/creators/[id]/page.tsx:193` adds an unused silent-refetch mode; the comment explicitly says no caller uses it. This is unrelated anticipatory refactoring and should be omitted from this parity fix.
