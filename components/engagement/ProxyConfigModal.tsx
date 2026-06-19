/**
 * ProxyConfigModal — configure a per-account residential/mobile proxy URL
 * for the warmup bot.
 *
 * The server encrypts the URL (AES-256-GCM) and never returns the plaintext.
 * This modal never receives the existing value — it only shows whether a
 * proxy is configured (via the `hasProxy` prop) and lets the user set a new
 * one or remove it.
 */
"use client";

import { useState } from "react";
import { Globe, ShieldCheck, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/lib/toast-context";

interface ProxyConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountId: string;
  accountLabel: string;
  hasProxy: boolean;
  onSaved: (hasProxy: boolean) => void;
}

export function ProxyConfigModal({
  isOpen,
  onClose,
  accountId,
  accountLabel,
  hasProxy,
  onSaved,
}: ProxyConfigModalProps) {
  const [proxyUrl, setProxyUrl] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  const handleSave = async () => {
    setError(null);

    const trimmed = proxyUrl.trim();
    if (!trimmed) {
      setError("Paste your proxy URL");
      return;
    }

    // Client-side URL sanity check before hitting the API. The server
    // revalidates with Zod — this just gives faster feedback.
    try {
      const u = new URL(trimmed);
      const ok = ["http:", "https:", "socks5:", "socks4:"].includes(u.protocol);
      if (!ok || !u.hostname) throw new Error("invalid");
    } catch {
      setError("Must be http://, https://, socks5:// or socks4:// URL with a host");
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/proxy`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proxyUrl: trimmed }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Failed to save proxy");
        return;
      }
      toast.success("Proxy saved");
      onSaved(true);
      setProxyUrl("");
      onClose();
    } catch {
      setError("Network error, try again");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClear = async () => {
    if (!confirm("Remove the proxy for this account? Warmup will run through the worker's IP.")) {
      return;
    }
    setIsClearing(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/proxy`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to clear proxy");
        return;
      }
      toast.success("Proxy cleared");
      onSaved(false);
      onClose();
    } catch {
      toast.error("Network error, try again");
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Warmup Proxy">
      <div className="space-y-5">
        <div className="flex items-center gap-2 text-sm text-themed-muted">
          <Globe className="w-4 h-4" />
          <span>{accountLabel}</span>
          {hasProxy ? (
            <Badge variant="success" className="text-[10px] px-1.5 py-0 h-4">
              Configured
            </Badge>
          ) : (
            <Badge variant="default" className="text-[10px] px-1.5 py-0 h-4">
              Not set
            </Badge>
          )}
        </div>

        <div className="surface-secondary border border-themed rounded-lg p-3 text-xs text-themed-muted space-y-1.5">
          <p className="flex items-start gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--color-success)]" />
            <span>
              One IP per account prevents cross-account cluster detection.{" "}
              <strong className="text-themed">Mobile 4G/5G proxies</strong> are safest
              (85-99 IP trust score); residential is good; datacenter = blocked.
            </span>
          </p>
          <p>
            Format: <code className="font-mono text-[11px]">http://user:pass@host:port</code>
            {" "}(also accepts <code className="font-mono text-[11px]">https://</code>,
            {" "}<code className="font-mono text-[11px]">socks5://</code>).
          </p>
          <p>
            Your URL is AES-256-GCM encrypted before storage and never shown again.
          </p>
        </div>

        <div>
          <label className="text-xs font-medium text-themed-muted mb-1.5 block">
            {hasProxy ? "Replace proxy URL" : "Proxy URL"}
          </label>
          <Input
            type="password"
            autoComplete="off"
            value={proxyUrl}
            onChange={(e) => {
              setProxyUrl(e.target.value);
              if (error) setError(null);
            }}
            placeholder="http://user:pass@host:port"
            error={error ?? undefined}
          />
        </div>

        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-between pt-2">
          {hasProxy ? (
            <Button
              variant="danger"
              size="sm"
              onClick={handleClear}
              isLoading={isClearing}
              disabled={isSaving}
            >
              <Trash2 className="w-4 h-4 mr-1.5" />
              Remove proxy
            </Button>
          ) : (
            <div />
          )}
          <div className="flex gap-2 sm:ml-auto">
            <Button variant="secondary" size="sm" onClick={onClose} disabled={isSaving || isClearing}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSave}
              isLoading={isSaving}
              disabled={isClearing || !proxyUrl.trim()}
            >
              Save
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
