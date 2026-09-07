// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
const legacy=vi.hoisted(()=>({service:"auto-refresh-views",status:"ok",lastRunAt:new Date().toISOString(),message:"76 users, 7613 posts synced, 37 errors"}));
vi.mock("ioredis",()=>({default:class { hgetall=async()=>({"auto-refresh-views":JSON.stringify(legacy)}); }}));
vi.mock("framer-motion",()=>({motion:new Proxy({}, {get:(_t,tag)=>(props:Record<string,unknown>)=>{const {children,initial,animate,exit,transition,...rest}=props;return createElement(String(tag),rest,children as ReactNode);}})}));
vi.mock("recharts",()=>{const Box=({children}:{children?:ReactNode})=>createElement("div",null,children);const Nothing=()=>null;return {ResponsiveContainer:Box,AreaChart:Box,LineChart:Box,BarChart:Box,Area:Nothing,Line:Nothing,Bar:Nothing,XAxis:Nothing,YAxis:Nothing,CartesianGrid:Nothing,Tooltip:Nothing};});
import { readAllHeartbeats } from "@/lib/worker-heartbeat";
import AdminStatsTab from "../AdminStatsTab";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it("the existing legacy37-error receipt renders in attention as Error, never Healthy",async()=>{
 const result=await readAllHeartbeats();
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:true,json:async()=>({...result,known:["auto-refresh-views"]})}));
 render(<AdminStatsTab stats={null} usageData={null} usageRange="7" usageLoading={false} deletingId={null} togglingPlanId={null} togglingAdminRoleId={null} togglingOnboardingId={null} currentUserId={null} onSetUsageRange={()=>{}} onDeleteBrand={()=>{}} onTogglePlan={()=>{}} onToggleAdminRole={()=>{}} onToggleOnboarding={()=>{}} />);
 expect(await screen.findByText("Auto View Refresh")).toBeTruthy();
 expect(screen.getByText("Error")).toBeTruthy();
 expect(screen.queryByText("Healthy")).toBeNull();
 expect(screen.getByText(legacy.message)).toBeTruthy();
});
