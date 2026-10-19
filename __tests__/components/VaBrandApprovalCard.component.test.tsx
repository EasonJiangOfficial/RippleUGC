// @vitest-environment jsdom
/**
 * VaBrandApprovalCard — React Testing Library component test (Ultra Inc 4).
 *
 * FOCUS (area = card-moneyfree):
 *   1. Renders the money-free read model: student name, brand/campaign label,
 *      signed-URL 9:16 video preview, caption, and platform + @handle chips.
 *   2. Exposes Approve + Needs-changes controls and wires them to the callbacks
 *      with the exact args the parent queue expects.
 *   3. MONEY-FREE leakage guard — even when the incoming row object smuggles
 *      pay/CPM/earnings/budget/token fields (realistic: the Prisma model has
 *      them; a whitelist regression could let them through), NONE of those
 *      values reach the rendered DOM.
 *   4. The "Send to brand" affordance copies a signed link + one-liner to the
 *      clipboard AND fires onSendToBrand (the vaSentToBrandAt stamp), then the
 *      card flips to the "Sent / waiting Nh" state.
 *
 * These are behavioral assertions on real side effects (callback args, clipboard
 * payload, DOM text) — never "does not throw".
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VaBrandApprovalCard } from '@/components/va/VaBrandApprovalCard';
import type { VaApprovalQueueRow } from '@/lib/va/approval-queue';

// Keep the shared Button hermetic (no impersonation status fetch on mount).
vi.mock('@/components/ImpersonationBanner', () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

const SIGNED_URL =
  'https://storage.example.com/signed/video.mp4?token=abc&expires=999';

function makeRow(overrides: Partial<VaApprovalQueueRow> = {}): VaApprovalQueueRow {
  return {
    id: 'post-1',
    caption: 'Behind the scenes of the new drop',
    // Round time so no minute/hour digit collides with money-value assertions.
    scheduledAt: '2026-08-01T09:00:00.000Z',
    createdAt: '2026-07-30T00:00:00.000Z',
    vaSentToBrandAt: null,
    vaDecidedAt: null,
    isBrandSponsored: true,
    student: { id: 'creator-9', name: 'Jordan Rivera' },
    campaign: {
      id: 'camp-1',
      name: 'Summer Launch',
      brandName: 'Acme Skincare',
      brandContactNote: null,
    },
    video: {
      id: 'vid-1',
      filename: 'cut.mp4',
      videoUrl: SIGNED_URL,
    },
    platforms: [
      { platform: 'TIKTOK', username: 'jordan.creates' },
      { platform: 'INSTAGRAM', username: 'jordan.ig' },
    ],
    ...overrides,
  };
}

const noop = async () => {};

describe('<VaBrandApprovalCard /> — money-free read model rendering', () => {
  it('renders the student name, brand label, scheduled date and caption', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('Jordan Rivera')).toBeInTheDocument();
    // brandName wins over campaign.name for the badge.
    expect(screen.getByText('Acme Skincare')).toBeInTheDocument();
    expect(screen.queryByText('Summer Launch')).not.toBeInTheDocument();
    expect(
      screen.getByText('Behind the scenes of the new drop'),
    ).toBeInTheDocument();
    // safeDate → "Aug 1, 2026 at ..." (local tz-agnostic prefix).
    expect(screen.getByText(/Aug 1, 2026/)).toBeInTheDocument();
  });

  it('falls back to campaign name when brandName is missing, and "Creator" for a blank student name', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({
          student: { id: 'creator-9', name: '   ' },
          campaign: {
            id: 'camp-1',
            name: 'Summer Launch',
            brandName: null,
            brandContactNote: null,
          },
        })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('Creator')).toBeInTheDocument();
    expect(screen.getByText('Summer Launch')).toBeInTheDocument();
  });

  it('renders the signed-URL video preview as the <video> src', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    const video = screen.getByTestId('va-approval-video');
    expect(video.tagName).toBe('VIDEO');
    expect(video.getAttribute('src')).toBe(SIGNED_URL);
  });

  it('renders a "No preview" placeholder (and no <video>) when the signed URL is null', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({ video: { id: 'v', filename: null, videoUrl: null } })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.queryByTestId('va-approval-video')).not.toBeInTheDocument();
    expect(screen.getByText('No preview')).toBeInTheDocument();
  });

  it('renders each platform with its @handle', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('@jordan.creates')).toBeInTheDocument();
    expect(screen.getByText('@jordan.ig')).toBeInTheDocument();
  });

  it('renders the platform glyph but no "@" text when a target has no username', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({
          platforms: [{ platform: 'YOUTUBE', username: null }],
        })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    // No "@undefined"/"@" leaked for the null-handle target.
    expect(screen.queryByText(/^@/)).not.toBeInTheDocument();
  });

  it('shows a "No caption" affordance when the caption is empty', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({ caption: '   ' })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('No caption')).toBeInTheDocument();
  });
});

describe('<VaBrandApprovalCard /> — brandless (Ultra own/community) post hides brand affordances', () => {
  // TEST 13: an ULTRA creator's OWN / community post has no brand to hand off to.
  // The brand chip, "Send to brand" affordance, and brand-contact note are ALL
  // hidden; the VA still approves / requests changes as their OWN decision.
  function brandlessRow(): VaApprovalQueueRow {
    return makeRow({
      isBrandSponsored: false,
      campaign: {
        id: 'camp-own',
        name: 'My personal series',
        brandName: null,
        // A contact note could linger on the row; it must STILL be hidden.
        brandContactNote: '#somewhere on Slack',
      },
    });
  }

  it('does NOT render the "Send to brand" button, brand chip, or contact note', () => {
    render(
      <VaBrandApprovalCard
        post={brandlessRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.queryByRole('button', { name: /send to brand/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/copies a shareable link/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Send to:/)).not.toBeInTheDocument();
    // No brand/campaign chip either (neither the brand name nor the campaign name).
    expect(screen.queryByText('My personal series')).not.toBeInTheDocument();
  });

  it('STILL renders Approve + Needs changes (the VA approves on their own)', () => {
    render(
      <VaBrandApprovalCard
        post={brandlessRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /needs changes/i })).toBeInTheDocument();
    // The video preview + caption + platforms still render.
    expect(screen.getByTestId('va-approval-video')).toBeInTheDocument();
    expect(screen.getByText('@jordan.creates')).toBeInTheDocument();
  });

  it('a brand-sponsored post is UNCHANGED — chip + send-to-brand still present (regression, test 14)', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('Acme Skincare')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send to brand/i })).toBeInTheDocument();
  });
});

describe('<VaBrandApprovalCard /> — MONEY-FREE leakage guard', () => {
  it('never renders pay / CPM / earnings / budget / token values even when the row smuggles them', () => {
    // Distinctive values that will NOT appear in the "Aug 1, 2026 at 9:00" date.
    const leaky = {
      ...makeRow(),
      // Top-level money-ish fields a careless select could add.
      payPerVideoCents: 77700,
      earningsCents: 88800,
      tokensAwarded: 55500,
      campaign: {
        id: 'camp-1',
        name: 'Summer Launch',
        brandName: 'Acme Skincare',
        brandContactNote: null,
        // Campaign pay fields from the real Prisma model.
        payPerVideoCents: 77700,
        cpmCents: 66600,
        budgetCents: 99900,
        totalPaidCents: 44400,
      },
      student: {
        id: 'creator-9',
        name: 'Jordan Rivera',
        payoutCents: 33300,
      },
    } as unknown as VaApprovalQueueRow;

    const { container } = render(
      <VaBrandApprovalCard
        post={leaky}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    const text = container.textContent ?? '';
    // None of the smuggled money values reach the DOM.
    for (const val of ['777', '888', '555', '666', '999', '444', '333']) {
      expect(text).not.toContain(val);
    }
    // No money vocabulary either.
    expect(text).not.toMatch(/\$/);
    expect(text).not.toMatch(/\bCPM\b/i);
    expect(text).not.toMatch(/earnings/i);
    expect(text).not.toMatch(/payout/i);
    expect(text).not.toMatch(/budget/i);
    expect(text).not.toMatch(/tokens?/i);
    expect(text).not.toMatch(/per video/i);

    // But the NEEDED money-free identity fields are still present.
    expect(text).toContain('@jordan.creates');
    expect(text).toContain('Acme Skincare');
    expect(text).toContain('Jordan Rivera');
  });
});

describe('<VaBrandApprovalCard /> — Approve spends credits', () => {
  it('names the creator charge on a boosted row', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({ premiumRail: true })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );
    const note = screen.getByTestId('approve-spends-credits');
    expect(note.textContent).toMatch(/spends/i);
    expect(note.textContent).toMatch(/credit/i);
  });

  it('prices Snapchat like every platform: Instagram + Snapchat is 1 credit', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({ premiumRail: true, platforms: [{ platform: 'INSTAGRAM', username: 'a' }, { platform: 'SNAPCHAT', username: 'b' }] })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );
    expect(screen.getByTestId('approve-spends-credits').textContent).toContain('1 credit');
    expect(screen.getByTestId('approve-spends-credits').textContent).not.toContain('0.5 credits');
  });

  it('M2: adds the billed Facebook crosspost unit: Instagram + Facebook + Snapchat is 1.5 credits', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow({ premiumRail: true, facebookCrosspostUnits: 1, platforms: [{ platform: 'INSTAGRAM', username: 'a' }, { platform: 'SNAPCHAT', username: 'b' }] })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );
    expect(screen.getByTestId('approve-spends-credits').textContent).toContain('1.5 credits');
  });

  it('hides the charge sentence on an ordinary row', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );
    expect(screen.queryByTestId('approve-spends-credits')).toBeNull();
  });
});

describe('<VaBrandApprovalCard /> — Approve / Needs-changes controls', () => {
  it('renders both decision controls in the default state', () => {
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByRole('button', { name: /approve/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /needs changes/i }),
    ).toBeInTheDocument();
    // The revision textarea is NOT shown until "Needs changes" is clicked.
    expect(screen.queryByTestId('va-needs-changes-note')).not.toBeInTheDocument();
  });

  it('clicking Approve calls onApprove with the exact post id', async () => {
    const onApprove = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <VaBrandApprovalCard
        post={makeRow({ id: 'post-42' })}
        onApprove={onApprove}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    await user.click(screen.getByRole('button', { name: /approve/i }));

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove).toHaveBeenCalledWith('post-42');
  });

  it('Needs-changes opens the note textarea and confirming sends the TRIMMED note to onNeedsChanges', async () => {
    const onNeedsChanges = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <VaBrandApprovalCard
        post={makeRow({ id: 'post-7' })}
        onApprove={noop}
        onNeedsChanges={onNeedsChanges}
        onSendToBrand={noop}
      />,
    );

    await user.click(screen.getByRole('button', { name: /needs changes/i }));

    const note = screen.getByTestId('va-needs-changes-note');
    expect(note).toBeInTheDocument();
    await user.type(note, '   Logo needs to be bigger   ');

    await user.click(screen.getByRole('button', { name: /send back to editor/i }));

    expect(onNeedsChanges).toHaveBeenCalledTimes(1);
    expect(onNeedsChanges).toHaveBeenCalledWith('post-7', 'Logo needs to be bigger');
  });

  it('confirming Needs-changes with no note passes an empty string (not undefined)', async () => {
    const onNeedsChanges = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <VaBrandApprovalCard
        post={makeRow({ id: 'post-8' })}
        onApprove={noop}
        onNeedsChanges={onNeedsChanges}
        onSendToBrand={noop}
      />,
    );

    await user.click(screen.getByRole('button', { name: /needs changes/i }));
    await user.click(screen.getByRole('button', { name: /send back to editor/i }));

    expect(onNeedsChanges).toHaveBeenCalledWith('post-8', '');
  });

  it('Cancel closes the note editor and clears the typed note WITHOUT calling onNeedsChanges', async () => {
    const onNeedsChanges = vi.fn();
    const user = userEvent.setup();
    render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={onNeedsChanges}
        onSendToBrand={noop}
      />,
    );

    await user.click(screen.getByRole('button', { name: /needs changes/i }));
    await user.type(screen.getByTestId('va-needs-changes-note'), 'typed then bailed');
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));

    expect(onNeedsChanges).not.toHaveBeenCalled();
    expect(screen.queryByTestId('va-needs-changes-note')).not.toBeInTheDocument();

    // Re-opening starts from an empty note (state was reset).
    await user.click(screen.getByRole('button', { name: /needs changes/i }));
    expect(screen.getByTestId('va-needs-changes-note')).toHaveValue('');
  });
});

describe('<VaBrandApprovalCard /> — Send-to-brand affordance', () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    // Remove the stubbed clipboard so it can't bleed into other files.
    // (delete is safe because we defined it as configurable.)
    // @ts-expect-error — intentionally clearing the test stub.
    delete navigator.clipboard;
    vi.restoreAllMocks();
  });

  it('copies the signed link + one-liner AND fires onSendToBrand with the post id', async () => {
    const onSendToBrand = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    // userEvent.setup() installs its OWN clipboard stub on navigator.clipboard,
    // so re-install our spy AFTER setup to assert the exact copied payload.
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    render(
      <VaBrandApprovalCard
        post={makeRow({ id: 'post-55' })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={onSendToBrand}
      />,
    );

    await user.click(screen.getByRole('button', { name: /send to brand/i }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(
      `Here's today's video for Acme Skincare: ${SIGNED_URL}`,
    );

    await waitFor(() => expect(onSendToBrand).toHaveBeenCalledTimes(1));
    expect(onSendToBrand).toHaveBeenCalledWith('post-55');

    // Feedback: the button label flips to "Copied link!".
    expect(
      await screen.findByRole('button', { name: /copied link/i }),
    ).toBeInTheDocument();
  });

  it('still stamps (fires onSendToBrand) but does NOT copy when there is no signed URL', async () => {
    const onSendToBrand = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <VaBrandApprovalCard
        post={makeRow({ video: { id: 'v', filename: null, videoUrl: null } })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={onSendToBrand}
      />,
    );

    await user.click(screen.getByRole('button', { name: /send to brand/i }));

    expect(writeText).not.toHaveBeenCalled();
    await waitFor(() => expect(onSendToBrand).toHaveBeenCalledTimes(1));
  });

  it('renders the "Sent / waiting Nh" chip (not the send hint) once vaSentToBrandAt is set', () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
    render(
      <VaBrandApprovalCard
        post={makeRow({ vaSentToBrandAt: threeHoursAgo })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    expect(screen.getByText('Sent')).toBeInTheDocument();
    expect(screen.getByText(/waiting 3h/i)).toBeInTheDocument();
    // The pre-send hint copy is gone once sent.
    expect(
      screen.queryByText(/copies a shareable link/i),
    ).not.toBeInTheDocument();
  });

  it('renders the per-campaign brand-contact note only when present', () => {
    const { rerender } = render(
      <VaBrandApprovalCard
        post={makeRow()}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );
    // Null note → no "Send to:" hint.
    expect(screen.queryByText(/Send to:/)).not.toBeInTheDocument();

    rerender(
      <VaBrandApprovalCard
        post={makeRow({
          campaign: {
            id: 'camp-1',
            name: 'Summer Launch',
            brandName: 'Acme Skincare',
            brandContactNote: '#acme-approvals on Slack',
          },
        })}
        onApprove={noop}
        onNeedsChanges={noop}
        onSendToBrand={noop}
      />,
    );

    const card = screen.getByTestId('va-brand-approval-card');
    expect(within(card).getByText(/Send to:/)).toBeInTheDocument();
    expect(within(card).getByText(/#acme-approvals on Slack/)).toBeInTheDocument();
  });
});
