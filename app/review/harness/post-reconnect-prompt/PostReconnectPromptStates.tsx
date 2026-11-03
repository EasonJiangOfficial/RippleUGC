"use client";

import { useState } from "react";
import { PlatformsStep } from "@/components/posts/composer/ComposerPlatformsStep";
import { TrackingOnlyNotice } from "@/components/posts/AccountReconnectBanner";
import type { ComposerAccount } from "@/components/posts/composer/NewVideoComposer";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

const account = (id: string, platform: string, username: string, provider: string): ComposerAccount => ({
  id, platform, username, tokenExpiresAt: null, tokenExpired: false, provider,
});

const LOGIN = account("login", "INSTAGRAM", "maya.creates", "POST_FOR_ME");
const TRACK_TT = account("tt", "TIKTOK", "maya.tracks", PUBLIC_HANDLE_PROVIDER);
const TRACK_YT = account("yt", "YOUTUBE", "mayatube", PUBLIC_HANDLE_PROVIDER);

const STATES: ReadonlyArray<{
  id: string;
  label: string;
  accounts: ComposerAccount[];
  tracking: ComposerAccount[];
}> = [
  { id: "one", label: "One tracking-only account beside a login account", accounts: [LOGIN], tracking: [TRACK_TT] },
  { id: "several", label: "Several tracking-only accounts", accounts: [LOGIN], tracking: [TRACK_TT, TRACK_YT] },
  { id: "only", label: "Only tracking-only accounts: replaces the empty state", accounts: [], tracking: [TRACK_TT] },
];

const noop = () => {};

function StepState({ accounts, tracking }: { accounts: ComposerAccount[]; tracking: ComposerAccount[] }) {
  const [ids, setIds] = useState<string[]>(accounts.map((a) => a.id));
  return (
    <PlatformsStep
      hasCampaigns
      accounts={accounts}
      trackingAccounts={tracking}
      accountIds={ids}
      onToggleAccount={(id) => setIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
      onConnectAccounts={noop}
      advancedOpen={false}
      onToggleAdvanced={noop}
      // Instagram's own settings are not under review here.
      tiktokSelected={[]}
      youtubeSelected={[]}
      instagramSelected={[]}
      tiktokByAccount={{}}
      resolveYouTube={() => {
        throw new Error("no YouTube account is selected in this harness");
      }}
      instagramByAccount={{}}
      setTiktokByAccount={noop}
      setYoutubeByAccount={noop}
      setInstagramByAccount={noop}
    />
  );
}

export function PostReconnectPromptStates() {
  return (
    <div className="space-y-8">
      {STATES.map((s) => (
        <section key={s.id} data-testid={`state-${s.id}`} className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-wide text-themed-muted">{s.label}</p>
          {/* max-w-xl approximates the composer column. */}
          <div className="max-w-xl rounded-2xl surface-card p-4">
            <StepState accounts={s.accounts} tracking={s.tracking} />
          </div>
        </section>
      ))}
      <section data-testid="state-page" className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-themed-muted">
          Auto Poster page, no login account at all
        </p>
        <div className="max-w-3xl">
          <TrackingOnlyNotice accounts={[TRACK_TT]} onConnect={noop} />
        </div>
      </section>
    </div>
  );
}
