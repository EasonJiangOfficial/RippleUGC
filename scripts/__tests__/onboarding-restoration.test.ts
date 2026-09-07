import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PINNED_VIDEOS, PINNED_SOURCE_PLAN_SHA256, PRODUCTION_PROJECT, addLessonMappings, stableId, stableStorageKey, rawHash, validateRestorationPlan, productionTarget, type RestorationPlan } from '../lib/onboarding-restoration-plan';
vi.mock('../lib/onboarding-restoration-db', () => ({ reserveLessons:vi.fn(), attachVerifiedVideo:vi.fn(), attachRoadmapMappings:vi.fn().mockResolvedValue('applied'), readSettings:vi.fn(), assertBaseline:vi.fn().mockReturnValue('applied') }));
import { applyRestoration } from '../lib/onboarding-restoration-apply';
import { reserveLessons, attachRoadmapMappings } from '../lib/onboarding-restoration-db';
function plan():RestorationPlan {
 const videos=PINNED_VIDEOS.map((p,i)=>({ ...p, sourcePath:'/synthetic/source', durationSec:Math.round(p.durationSeconds), lessonId:stableId(p.slug), storageKey:stableStorageKey('org',stableId(p.slug),p.sha256),sortOrder:i,lessonExisted:false,transcodeAction:'transcode' }));
 return {version:1,sourcePlanSha256:PINNED_SOURCE_PLAN_SHA256,project:PRODUCTION_PROJECT,bucket:'test',region:'test',redisHost:'test',orgId:'org',courseId:'course',moduleId:'module',courseExisted:false,moduleExisted:false,baseline:null,baselineSqlNull:true,baselineHash:rawHash(null),afterHash:rawHash(addLessonMappings(null,videos)),videos};
}
function setup(status='PENDING') {
 const p=plan(); const receipt={planSha256:'test',videos:{}};
 const db={lesson:{findUniqueOrThrow:vi.fn(({where})=>Promise.resolve({videoPath:p.videos.find(v=>v.lessonId===where.id)!.storageKey,videoRenditionPath:null,videoTranscodeStatus:status}))}};
 return {db:db as any,plan:p,receipt,storage:{headObject:vi.fn().mockResolvedValue(null),uploadLocalFile:vi.fn(),downloadToLocalFile:vi.fn(),createSignedDownloadUrl:vi.fn()},saveReceipt:vi.fn(),enqueue:vi.fn().mockResolvedValue(true),verifyFile:vi.fn(),verifyStored:vi.fn(),verifyRange:vi.fn()};
}
beforeEach(()=>vi.clearAllMocks());
describe('pinned restoration',()=>{
 it('preserves legacy media, step order and all unrelated raw settings',()=>{
  const p=plan(); const raw={order:['publish','discord'],unknown:{x:2},steps:{discord:{lessonId:'existing',lessonIds:[],custom:'keep'}}};
  const result:any=addLessonMappings(raw,p.videos);
  expect(result.steps.discord.lessonIds).toEqual(['existing',p.videos[0].lessonId]);
  expect(result.order).toEqual(raw.order);expect(result.unknown).toEqual(raw.unknown);expect(result.steps.discord.custom).toBe('keep');
  expect(raw.steps.discord.lessonIds).toEqual([]);
  expect(addLessonMappings(result,p.videos)).toEqual(result);
  expect(result.steps.credits.lessonIds).toEqual(p.videos.filter(v=>v.stepId==='credits').map(v=>v.lessonId));
 });
 it('rejects changed files, foreign storage ownership and lost baseline',()=>{
  const p=plan();expect(()=>validateRestorationPlan(p)).not.toThrow();
  p.videos[0].sha256='changed';expect(()=>validateRestorationPlan(p)).toThrow();
  const foreign=plan();foreign.videos[0].storageKey=foreign.videos[1].storageKey;expect(()=>validateRestorationPlan(foreign)).toThrow();
  const stale=plan();stale.baseline={changed:true};expect(()=>validateRestorationPlan(stale)).toThrow();
 });
 it.each(['postgresql://postgres:p@127.0.0.1:5435/postgres','postgresql://postgres.other:p@aws-0-us-east-1.pooler.supabase.com/postgres'])( 'rejects unapproved target %s', url=>expect(()=>productionTarget({NODE_ENV:'production',RAILWAY_ENVIRONMENT_NAME:'production',ONBOARDING_RESTORE_DATABASE_URL:url})).toThrow());
 it('requires an explicit production queue namespace even when NODE_ENV is production',()=>{
  const env:NodeJS.ProcessEnv={NODE_ENV:'production',ONBOARDING_RESTORE_DATABASE_URL:`postgresql://postgres:p@db.${PRODUCTION_PROJECT}.supabase.co/postgres`,SUPABASE_URL:`https://${PRODUCTION_PROJECT}.supabase.co`,S3_BUCKET_NAME:'reviewed',AWS_REGION:'us-east-1',REDIS_URL:'redis://reviewed.example:6379'};
  expect(()=>productionTarget(env)).toThrow('namespace');
  expect(()=>productionTarget({...env,RAILWAY_ENVIRONMENT_NAME:'production'})).not.toThrow();
  expect(()=>productionTarget({...env,VERCEL_ENV:'production'})).not.toThrow();
 });
 it('verifies all files before any database reservation',async()=>{
  const a=setup();a.verifyFile.mockRejectedValue(new Error('bad hash'));await expect(applyRestoration(a)).rejects.toThrow('bad hash');expect(reserveLessons).not.toHaveBeenCalled();
 });
 it('does not map incomplete or failed upload and safely retries without overwriting existing objects',async()=>{
  const a=setup();a.verifyStored.mockRejectedValueOnce(new Error('incomplete'));await expect(applyRestoration(a)).rejects.toThrow('incomplete');expect(attachRoadmapMappings).not.toHaveBeenCalled();
  a.storage.headObject.mockResolvedValue({contentLength:1} as any);a.storage.uploadLocalFile.mockClear();await applyRestoration(a);expect(a.storage.uploadLocalFile).not.toHaveBeenCalled();expect(attachRoadmapMappings).toHaveBeenCalledTimes(1);
 });
 it('requires queue confirmation before mapping',async()=>{const a=setup();a.enqueue.mockResolvedValue(false);await expect(applyRestoration(a)).rejects.toThrow('enqueue');expect(attachRoadmapMappings).not.toHaveBeenCalled();});
 it('records failed transcoding honestly while verified original remains playable',async()=>{const a=setup('FAILED');await applyRestoration(a);expect(a.enqueue).not.toHaveBeenCalled();expect(Object.values(a.receipt.videos).every((v:any)=>v.transcodeConfirmed===false&&v.transcodeStatus==='FAILED'&&v.playback==='original')).toBe(true);});
});
