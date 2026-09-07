import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { makeTestPrisma } from './db';
import { inspectRestoration, reserveLessons, attachVerifiedVideo, attachRoadmapMappings, readSettings } from '../scripts/lib/onboarding-restoration-db';
import { PINNED_SOURCE_PLAN_SHA256, PRODUCTION_PROJECT, addLessonMappings, rawHash, type RestorationPlan } from '../scripts/lib/onboarding-restoration-plan';
const db=makeTestPrisma(); let plan:RestorationPlan;
beforeAll(async()=>{
 if (new URL(process.env.DATABASE_URL!).pathname !== '/ripple_onboarding_restore_test') throw new Error('Dedicated restoration test DB required');
 await db.$executeRawUnsafe('TRUNCATE "User", "Course", "SiteSettings" CASCADE');
 await db.user.create({data:{id:'restore-test-platform',email:'restore@example.test',role:'BRAND',orgType:'BRAND',isPlatformOrg:true}});
 await db.siteSettings.create({data:{id:'default',maintenanceMode:true,creatorRoadmapOverrides:{order:['publish','discord'],unknown:'preserve',steps:{discord:{lessonId:'old-lesson',lessonIds:[],subtitle:'keep'}}}}});
 const inventory=await inspectRestoration(db);
 const videos=inventory.videos.map(v=>({...v,sourcePath:'/synthetic',durationSec:Math.round(v.durationSeconds),transcodeAction:'transcode'}));
 plan={version:1,project:PRODUCTION_PROJECT,sourcePlanSha256:PINNED_SOURCE_PLAN_SHA256,bucket:'test',region:'test',redisHost:'test',...inventory,videos,baselineHash:rawHash(inventory.baseline),afterHash:rawHash(addLessonMappings(inventory.baseline,videos))};
});
afterAll(async()=>db.$disconnect());
describe.sequential('restoration database boundaries',()=>{
 it('concurrent reservations and retries create only nine lessons',async()=>{
  await Promise.all([reserveLessons(db,plan),reserveLessons(db,plan)]);
  expect(await db.lesson.count({where:{moduleId:plan.moduleId}})).toBe(9);
  expect(await db.course.count({where:{id:plan.courseId}})).toBe(1);
 });
 it('incomplete attachments cannot publish settings',async()=>{
  await attachVerifiedVideo(db,plan,plan.videos[0]);
  await expect(attachRoadmapMappings(db,plan)).rejects.toThrow('Not all nine');
  expect(rawHash((await readSettings(db)).creatorRoadmapOverrides)).toBe(plan.baselineHash);
 });
 it('concurrent unrelated edit is preserved and blocks mappings',async()=>{
  for(const video of plan.videos)await attachVerifiedVideo(db,plan,video);
  await db.siteSettings.update({where:{id:'default'},data:{creatorRoadmapOverrides:{changedByAdmin:true}}});
  await expect(attachRoadmapMappings(db,plan)).rejects.toThrow('Roadmap changed');
  expect((await readSettings(db)).creatorRoadmapOverrides).toEqual({changedByAdmin:true});
  await db.siteSettings.update({where:{id:'default'},data:{creatorRoadmapOverrides:plan.baseline as any}});
 });
 it('atomic mapping preserves raw values, ordering and unrelated settings; repeat is no-op',async()=>{
  const results=await Promise.all([attachRoadmapMappings(db,plan),attachRoadmapMappings(db,plan)]);
  expect(results.sort()).toEqual(['already-applied','applied']);
  const settings=await db.siteSettings.findUniqueOrThrow({where:{id:'default'}});
  expect(settings.maintenanceMode).toBe(true);
  expect(settings.creatorRoadmapOverrides).toEqual(addLessonMappings(plan.baseline,plan.videos));
  expect((settings.creatorRoadmapOverrides as any).steps.discord.lessonIds).toEqual(['old-lesson',plan.videos[0].lessonId]);
  await reserveLessons(db,plan);expect(await db.lesson.count({where:{moduleId:plan.moduleId}})).toBe(9);
 });
 it('foreign ownership change refuses attachment and mapping',async()=>{
  await db.course.update({where:{id:plan.courseId},data:{brandId:'foreign'}});
  await expect(attachVerifiedVideo(db,plan,plan.videos[0])).rejects.toThrow('ownership');
  await expect(attachRoadmapMappings(db,plan)).rejects.toThrow('ownership');
 });
});
