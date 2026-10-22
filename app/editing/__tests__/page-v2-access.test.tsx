import {beforeEach,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({plan:vi.fn(),access:vi.fn(),nav:vi.fn(),stamp:vi.fn(),session:vi.fn()}));
vi.mock('@/lib/editor/require-lite-editing',()=>({redirectIfLiteEditingLocked:f.plan}));
vi.mock('@/app/editing/require-editing-access',()=>({requireEditingAccess:f.access}));
vi.mock('@/lib/creator/require-onboarding-nav',()=>({redirectIfCreatorNavLocked:f.nav}));
vi.mock('@/lib/creator/editing-visit',()=>({markEditingVisited:f.stamp}));
vi.mock('next-auth',()=>({getServerSession:f.session}));
vi.mock('@/lib/auth',()=>({authOptions:{}}));
vi.mock('@/components/creator-editing/EditingQueueView',()=>({EditingQueueView:()=>null}));
import EditingPage from '../page';
beforeEach(()=>{vi.resetAllMocks();f.session.mockResolvedValue({user:{id:'trial-creator'}});f.nav.mockRejectedValue(new Error('old campaign lock'));});
it('opens the actual page without invoking the obsolete campaign prerequisite',async()=>{
 expect(await EditingPage()).toBeTruthy();expect(f.nav).not.toHaveBeenCalled();
 // 2026-10-21: the plan-only Lite lock left this page (an assigned editor
 // unlocks editing on any plan); requireEditingAccess is the one gate.
 expect(f.plan).not.toHaveBeenCalled();expect(f.access).toHaveBeenCalledOnce();expect(f.stamp).toHaveBeenCalledWith('trial-creator');
});
it('an access refusal still stops the page before recording any visit',async()=>{
 f.access.mockRejectedValue(new Error('NEXT_REDIRECT:/posts/create'));await expect(EditingPage()).rejects.toThrow('NEXT_REDIRECT:/posts/create');expect(f.stamp).not.toHaveBeenCalled();
});
