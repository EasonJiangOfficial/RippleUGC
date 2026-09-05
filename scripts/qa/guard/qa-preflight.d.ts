/** Types for the CommonJS guard, so its vitest suite is type-checked too. */
export declare function isLoopbackHost(hostname: string): boolean;
export declare function stubServiceFor(hostname: string): string | null;
export declare function rewrittenUrl(url: URL, service: string, base?: string): string;
export declare function classify(
  rawUrl: string | URL,
): { kind: "allow" } | { kind: "rewrite"; url: string; service: string } | { kind: "deny"; host: string };
export declare function environmentViolations(env: Record<string, string | undefined>): string[];
export declare function installEgressGuard(): void;
export declare function denialError(host: string): Error;
export declare function run(env?: Record<string, string | undefined>): void;
export declare const QA_ORIGIN: string;
