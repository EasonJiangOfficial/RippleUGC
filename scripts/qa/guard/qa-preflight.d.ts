/** Types for the CommonJS guard, so its vitest suite is type-checked too. */
type Env = Record<string, string | undefined>;

export declare function isLoopbackHost(hostname: string): boolean;
export declare function stubServiceFor(hostname: string): string | null;
export declare function rewrittenUrl(url: URL, service: string, base?: string): string;
export declare function classify(
  rawUrl: string | URL,
): { kind: "allow" } | { kind: "rewrite"; url: string; service: string } | { kind: "deny"; host: string };
export declare function environmentViolations(env: Env): string[];
export declare function installEgressGuard(): void;
export declare function denialError(host: string): Error;
export declare function run(env?: Env): void;
export declare const QA_ORIGIN: string;
export declare const KNOWN_SERVICES: readonly string[];
export declare function qaOrigin(env?: Env): string;
export declare function socketTargetHost(args: unknown[]): string | null;
export declare function binaryName(file: string): string;
export declare function isNodeChild(file: string): boolean;
export declare function shellHead(command: string): string;
export declare function assertChildAllowed(file: string, argv?: readonly string[]): string;
export declare function envWithGuard(env?: Env): Env;
export declare function childAllowList(env?: Env): Set<string>;
export declare function installSocketGuard(): void;
export declare function installChildProcessGuard(): void;

/** Round 2 — the doors below the socket floor. */
export declare function installProcessBindingGuard(): void;
export declare function installDgramGuard(): void;
export declare function installDnsGuard(): void;
export declare function installPrismaGuard(): void;
/** One Postgres URL's violations, shared by the env assertion and the Prisma rail. */
export declare function databaseUrlViolations(rawDb: string | undefined, label?: string): string[];
export declare function prismaUrlOf(options: unknown, env?: Env): string | undefined;
export declare function assertQaPrismaUrl(options: unknown, env?: Env): void;
export declare function prismaUrlViolations(rawUrl: string | undefined, env?: Env): string[];
export declare function resolveBinaryPath(file: string): string | null;
export declare function assertArgsLocal(name: string, argv: readonly string[]): void;
export declare function effectiveCommand(
  file: string,
  args?: readonly string[],
  options?: { shell?: boolean | string },
): { bin: string; argv: readonly string[] };

/** Round 4 — the last mistake-reachable escapes. */
/** Is the guard actually installed in THIS process? The fact, not `QA_GUARD`'s
 *  presence — a `NODE_OPTIONS=` prefix strips the preload and leaves the
 *  variable behind. */
export declare function guardInstalled(): boolean;
/** The verb a git/docker argv really runs: global flags with separate values
 *  skipped, a docker management group resolved. */
export declare function parseVerb(
  name: string,
  argv: readonly string[],
): { group: string | null; verb: string | null; rest: string[] };
export declare const GIT_LOCAL_VERBS: ReadonlySet<string>;
export declare const DOCKER_LOCAL_VERBS: ReadonlySet<string>;
export declare const DOCKER_CONTAINER_SUBCOMMANDS: ReadonlySet<string>;
