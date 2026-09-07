import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Prisma} from '@prisma/client';
import {makeTestPrisma} from './db';
vi.mock('@/lib/prisma',async()=>({prisma:(await import('./db')).makeTestPrisma()}));
vi.mock('@/lib/site-settings',()=>({getSiteSettings:async()=>({viewFreezeDays:14})}));
vi.mock('@/lib/redis-pubsub',()=>({getPublisher:()=>({get:async()=>null,set:async()=>null})}));
vi.mock('@/lib/capacity/instrument',()=>({captureRapidApiHeaders:()=>{},meterRapidApiRequest:()=>{},meterYouTubeApiUnits:()=>{}}));
vi.mock('@/lib/usage/meter',()=>({meterUsage:async()=>{}}));
vi.mock('@/lib/scrape/looter2',()=>({LOOTER2_HOST:'instagram-looter2.p.rapidapi.com',looter2RequestHeaders:async()=>({'X-RapidAPI-Key':process.env.RAPIDAPI_KEY!,'X-RapidAPI-Host':'instagram-looter2.p.rapidapi.com'})}));
vi.mock('@/lib/scrape/tiktok-api23-budget',()=>({ensureTikTokApi23Budget:async()=>{}}));
vi.mock('@/lib/scrape/youtube-data-budget',()=>({ensureYouTubeUnitBudget:async()=>{},burnRemainingYouTubeBudget:()=>{}}));
vi.mock('@/lib/inspiration/thumbnail-mirror',()=>({mirrorThumbnails:async(items:unknown[])=>items.map(()=>({url:null,durable:false})),platformPostThumbnailFields:()=>({mediaUrl:null,thumbnailMirroredAt:null})}));
import {adminAttachPartnerHandle} from '@/lib/connected-account/admin-connect';
import {createBoostedFeedScraper} from '@/lib/scrape/boosted-public-feed';
import {createFacebookScraper} from '@/lib/scrape/facebook-scraper3';
import {runBoostedFeedRefresh} from '@/worker/boosted-feed-refresh';
import {runBoostedFacebookRefresh} from '@/worker/boosted-facebook-refresh';
import {prisma as workerDb} from '@/lib/prisma';
const enabled=process.env.LIVE_PROVIDER_PROOF==='1';
const db=makeTestPrisma(),prefix=`provider-runtime-${process.pid}`;
const accounts:string[]=[],users:string[]=[];
const adminId=`${prefix}-admin`;
const dir='/private/tmp/ripple-provider-runtime-receipts';
let requests=0,replay=false;
const aggregates:Record<string,unknown>[]=[];
const cache=new Map<string,{body:string,status:number,headers:Record<string,string>}>();
const statuses:{host:string,path:string,status:number}[]=[];
const liveFetch:typeof fetch=async(input,init)=>{
 const u=new URL(String(input));
 if(!['instagram-looter2.p.rapidapi.com','tiktok-api23.p.rapidapi.com','www.googleapis.com','facebook-scraper3.p.rapidapi.com'].includes(u.hostname)||(init?.method??'GET')!=='GET')throw new Error('Provider proof permits only scoped GET');
 const sanitized=new URL(u);sanitized.searchParams.delete('key');
 const key=createHash('sha256').update(sanitized.toString()).digest('hex');
 let record=cache.get(key);
 if(!record && process.env.PROVIDER_PROOF_REPLAY==='1' && existsSync(`${dir}/${key}.json`)){record=JSON.parse(readFileSync(`${dir}/${key}.json`,'utf8'));cache.set(key,record!);}
 if(!record && process.env.PROVIDER_PROOF_REPLAY==='1')throw new Error('Missing captured response; network disabled');
 if(!record){
  if(replay)throw new Error('Unexpected request on replay');
  if(requests>=12)throw new Error('Twelve request limit reached');requests++;
  const response=await fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(20000)});
  record={body:await response.text(),status:response.status,headers:Object.fromEntries(response.headers)};cache.set(key,record);
  writeFileSync(`${dir}/${key}.json`,JSON.stringify(record),{mode:0o600});
  statuses.push({host:u.hostname,path:u.pathname,status:response.status});
  writeFileSync(`${dir}/summary.json`,JSON.stringify({requests,statuses}),{mode:0o600});
 }
 return new Response(record.body,{status:record.status,headers:record.headers});
};
beforeAll(async()=>{if(!enabled)return;mkdirSync(dir,{recursive:true,mode:0o700});const keys=JSON.parse(readFileSync('/private/tmp/ripple-provider-proof-keys.json','utf8'));process.env.RAPIDAPI_KEY=keys.RAPIDAPI_KEY;process.env.GOOGLE_API_KEY=keys.GOOGLE_API_KEY;await db.$connect();users.push(adminId);await db.user.create({data:{id:adminId,email:`${adminId}@ripple.test`,role:'CREATOR',adminRole:'ADMIN',plan:'ADMIN'}});});
afterAll(async()=>{if(enabled){await db.user.deleteMany({where:{id:{in:users}}});writeFileSync(`${dir}/pipeline-proof.json`,JSON.stringify({liveProviderGetRequests:requests,aggregates}),{mode:0o600});console.log(JSON.stringify({liveProviderGetRequests:requests,statuses}));}await db.$disconnect();await workerDb.$disconnect();});
for(const [platform,handle] of [['INSTAGRAM','natgeo'],['TIKTOK','khaby.lame'],['YOUTUBE','GoogleDevelopers'],['FACEBOOK','facebook']] as const){
 (enabled?it:it.skip)(`${platform}: real admin attach → provider discovery → persisted metrics/cursor; replay is idempotent`,async()=>{
  replay=false;
  const id=`${prefix}-${platform}`;users.push(id);await db.user.create({data:{id,email:`${id}@ripple.test`,role:'CREATOR',plan:'MAX'}});
  const campaign=await db.campaign.create({data:{userId:id,name:'Disposable provider proof',fulfilment:'BOOSTED',paymentPerVideo:0}});
  const attached=await adminAttachPartnerHandle({adminUserId:adminId,campaignId:campaign.id,platform,handle});
  expect(attached.ok).toBe(true);if(!attached.ok||!attached.account)throw new Error('Attach did not return account');
  const accountId=attached.account.id;accounts.push(accountId);
  const repeat=await adminAttachPartnerHandle({adminUserId:adminId,campaignId:campaign.id,platform,handle});expect(repeat.ok&&repeat.account?.id).toBe(accountId);
  expect(await db.adminAccountConnection.count({where:{connectedAccountId:accountId}})).toBe(1);
  const run=()=>platform==='FACEBOOK'?runBoostedFacebookRefresh({scraper:createFacebookScraper({fetch:liveFetch}),maxPages:1}):runBoostedFeedRefresh({scraper:createBoostedFeedScraper(platform,{fetch:liveFetch,maxRequests:4}),maxPages:1});
  const first=await run();
  console.log(JSON.stringify({platform,phase:'first',...first}));
  expect(first.errors).toBe(0);expect(first.pages).toBe(1);
  const before=await db.platformPost.findMany({where:{connectedAccountId:accountId}});expect(before.length).toBeGreaterThan(0);
  const account=await db.connectedAccount.findUniqueOrThrow({where:{id:accountId}});const state=platform==='FACEBOOK'?account.boostedFacebookSyncState:account.boostedFeedSyncState;expect(state).toBeTruthy();
  const snapshots=await db.postViewSnapshot.count({where:{platformPost:{connectedAccountId:accountId}}});
  await db.connectedAccount.update({where:{id:accountId},data:platform==='FACEBOOK'?{boostedFacebookSyncState:Prisma.DbNull}:{boostedFeedSyncState:Prisma.DbNull}});
  replay=true;const repeated=await run();expect(repeated.errors).toBe(0);expect(await db.platformPost.count({where:{connectedAccountId:accountId}})).toBe(before.length);
  expect(await db.postViewSnapshot.count({where:{platformPost:{connectedAccountId:accountId}}})).toBe(snapshots);
  aggregates.push({platform,persistedPosts:before.length,knownViewMetrics:before.filter(x=>x.viewsSyncedAt!==null).length,unknownViewMetrics:before.filter(x=>x.viewsSyncedAt===null).length,cursorPersisted:true,replayDuplicatePosts:0,replayDuplicateSnapshots:0});
  await db.connectedAccount.update({where:{id:accountId},data:{disconnectedAt:new Date()}});
 },90000);
}
