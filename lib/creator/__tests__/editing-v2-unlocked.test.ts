import {expect,it} from 'vitest';
import {buildCreatorOnboardingRoadmap, navLockStep, creatorOnboardingBounce, resolveCreatorNavRules, creatorRoadmapStepDefaults} from '../onboarding-roadmap-shared';
import {effectivePlan} from '@/lib/plan-entitlement';
import {isLiteEditingLocked} from '@/lib/editor/lite-editing-lock';
const signals={campaignCount:0,accountCount:0,plannedPostCount:0,publishedPostCount:0,discordJoinConfigured:true,partnerCallRequired:true};
it('active MAX trial with no deals has no Editing sidebar lock or onboarding bounce',()=>{
 const trialPlan=effectivePlan({plan:'LITE',creatorTrialAcceptedAt:new Date(),creatorTrialCompletedAt:null,trialEndsAt:null,stripeSubscriptionId:null,trialDecisionMade:false});
 expect(trialPlan).toBe('MAX');
 const roadmap=buildCreatorOnboardingRoadmap(signals,trialPlan);
 expect(navLockStep('/editing',roadmap.steps,roadmap.navRules)).toBeNull();
 expect(creatorOnboardingBounce('/editing',roadmap)).toBeNull();
 expect(isLiteEditingLocked('MAX')).toBe(false);
});
it('persisted pre-V2 Editing overrides cannot restore the obsolete prerequisite',()=>{
 const old={'/editing':['campaign' as const]};
 const roadmap=buildCreatorOnboardingRoadmap(signals,'MAX',{navRules:old});
 expect(resolveCreatorNavRules(old,creatorRoadmapStepDefaults()).rules['/editing']).toBeUndefined();
 expect(navLockStep('/editing',roadmap.steps,old)).toBeNull();
 expect(creatorOnboardingBounce('/editing',{...roadmap,navRules:old})).toBeNull();
});
it('Lite editing plan lock and unrelated onboarding locks stay in place',()=>{
 const roadmap=buildCreatorOnboardingRoadmap(signals,'LITE');
 expect(isLiteEditingLocked('LITE')).toBe(true);
 expect(navLockStep('/finances',roadmap.steps,roadmap.navRules)).not.toBeNull();
});
