/** Never pass request bodies or headers to logging, even through this helper. */
export function redactMcpSecrets(value: unknown): string {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : JSON.stringify(value);
  return (text ?? "").replace(/rmcp_(at|rt|ac)_[A-Za-z0-9_-]+/g, "[redacted]");
}

export function logMcpAuth(event: string, fields: { userId?: string; grantId?: string; clientAuth?: "none" | "assertion_ignored" } = {}) {
  console.info(redactMcpSecrets({ evt: "mcp.auth", event, clientAuth: "none", ...fields }));
}
