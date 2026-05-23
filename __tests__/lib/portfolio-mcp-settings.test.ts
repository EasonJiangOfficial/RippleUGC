/**
 * Tests for the project-level `.claude/settings.json`.
 *
 * Why this exists: the portfolio worker seeds this file into each generation
 * workdir so the Claude CLI picks up the project's MCP declarations. The
 * `magic` MCP must be DECLARED in `mcpServers` (not just present as a
 * disabled stub) and the `TWENTYFIRST_API_KEY` env binding must be wired so
 * the worker process's env value reaches the spawned MCP child.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "fs";
import path from "path";

const SETTINGS_PATH = path.resolve(process.cwd(), ".claude/settings.json");

describe(".claude/settings.json", () => {
  it("exists", () => {
    expect(existsSync(SETTINGS_PATH)).toBe(true);
  });

  it("parses as JSON", () => {
    expect(() =>
      JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")),
    ).not.toThrow();
  });

  it("declares the `magic` MCP under mcpServers", () => {
    const parsed = JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as {
      mcpServers?: Record<string, unknown>;
      disabledMcpServers?: unknown;
    };
    expect(parsed.mcpServers).toBeDefined();
    expect(parsed.mcpServers).toHaveProperty("magic");
  });

  it("does NOT list `magic` in disabledMcpServers", () => {
    const parsed = JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as {
      disabledMcpServers?: unknown;
    };
    const disabled = parsed.disabledMcpServers;
    if (Array.isArray(disabled)) {
      expect(disabled).not.toContain("magic");
    } else if (disabled && typeof disabled === "object") {
      expect(disabled as Record<string, unknown>).not.toHaveProperty("magic");
    }
    // When the key is undefined entirely, there's nothing to check.
  });

  it("binds TWENTYFIRST_API_KEY in the magic MCP env using the CLI's substitution syntax", () => {
    const parsed = JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as {
      mcpServers?: {
        magic?: { env?: Record<string, string> };
      };
    };
    const env = parsed.mcpServers?.magic?.env ?? {};
    expect(env).toHaveProperty("TWENTYFIRST_API_KEY");
    // The Claude CLI substitutes `${VAR}` from the worker's environment at
    // MCP spawn time. Any other value (a literal key, a typo'd
    // placeholder) would silently leave the MCP unauthenticated. Allow
    // both `${TWENTYFIRST_API_KEY}` and `${env:TWENTYFIRST_API_KEY}` (the
    // latter is the long-form some MCP runners use).
    expect(env.TWENTYFIRST_API_KEY).toMatch(
      /^\$\{(env:)?TWENTYFIRST_API_KEY\}$/,
    );
  });
});
