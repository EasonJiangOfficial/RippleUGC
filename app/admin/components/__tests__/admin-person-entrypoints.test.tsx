// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AdminEditorsTab from '../AdminEditorsTab';
import AdminManageTab from '../AdminManageTab';
import type { AdminStats } from '../AdminUI';

vi.mock('framer-motion', () => ({ motion: new Proxy({}, { get: (_target, tag) =>
  ({ children, initial: _i, animate: _a, exit: _e, transition: _t, layoutId: _l, ...props }: Record<string, unknown>) =>
    createElement(String(tag), props, children as ReactNode) }) }));
vi.mock('../AdminPersonProfile', () => ({ AdminPersonProfile: ({ userId, view }: { userId: string; view: string }) =>
  <div data-testid="person-profile">{view}:{userId}</div> }));
vi.mock('../CreateOrgCard', () => ({ default: () => null }));

const editor = { id: 'ep1', userId: 'editor1', globalScope: true, active: true,
  approvedAt: '2026-09-01T00:00:00Z', grantedAt: '2026-09-01T00:00:00Z',
  applicationAnswers: null, portfolioUrl: null, weeklyVideoCapacity: null,
  user: { name: 'Jamie Editor', email: 'editor@example.test' } };
const user = { id: 'creator1', name: 'Alex Creator', email: 'creator@example.test', plan: 'PRO',
  adminRole: 'USER', postCount: 0, trialUser: false, trialCreditsRemaining: null,
  trialEndsAt: null, hasRealSubscription: true, onboardingCompleted: true,
  communities: [], brands: [], staff: [] };
const stats = { brands: { brandList: [] }, posts: { allUsers: [user], topUsers: [user] } } as unknown as AdminStats;
const noop = () => {};
const props = { stats, deletingId: null, togglingPlanId: null, togglingAdminRoleId: null,
  togglingOpsAlertsId: null, togglingOnboardingId: null, currentUserId: null, loginAsId: null,
  onLoginAs: noop, onDeleteBrand: noop, onDeleteUser: noop, onRestoreTrial: noop, onSetPlan: noop,
  onToggleAdminRole: noop, onToggleOpsAlerts: noop, onToggleOnboarding: noop, onSetTrialDays: noop,
  onCreateBrand: async () => ({ success: true }), onLoadStats: noop };

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () =>
  ({ editors: url === '/api/admin/editors' ? [editor] : [], earnings: [], requests: [], payoutsEnabled: false }) }))); });

describe('admin person profiles stay attached to existing directories', () => {
  it('opens the selected editor history and earnings together', async () => {
    render(<AdminEditorsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'View profile for Jamie Editor' }));
    expect(screen.getByRole('dialog', { name: 'Jamie Editor' })).toBeInTheDocument();
    expect(screen.getByTestId('person-profile')).toHaveTextContent('editor:editor1');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('person-profile')).not.toBeInTheDocument();
  });
  it('opens creator usage from the existing row without another page', () => {
    render(<AdminManageTab {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'View profile for Alex Creator' }));
    expect(screen.getByRole('dialog', { name: 'Alex Creator' })).toBeInTheDocument();
    expect(screen.getByTestId('person-profile')).toHaveTextContent('creator:creator1');
  });
  it('keeps account changes behind an expandable creator action area', () => {
    render(<AdminManageTab {...props} />);
    expect(screen.getByText('creator@example.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View profile for Alex Creator' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Account actions for Alex Creator' }));
    expect(screen.getByRole('button', { name: 'Delete' })).toBeVisible();
  });
  it('does not offer credit reporting without its existing grant', () => {
    render(<AdminManageTab {...props} canReviewCredits={false} />);
    expect(screen.queryByRole('button', { name: /View profile/ })).not.toBeInTheDocument();
  });
  it('does not offer the global job queue to editors-only admins', async () => {
    render(<AdminEditorsTab canViewJobs={false} />);
    await screen.findByText('Jamie Editor');
    expect(screen.queryByRole('tab', { name: 'Jobs' })).not.toBeInTheDocument();
  });
});
