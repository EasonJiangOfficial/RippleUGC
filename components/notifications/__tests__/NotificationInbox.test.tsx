// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const nav=vi.hoisted(()=>({path:"/editor",push:vi.fn()}));
vi.mock("next/navigation",()=>({usePathname:()=>nav.path,useRouter:()=>({push:nav.push})}));
import { NotificationInbox } from "../NotificationInbox";
const item={id:"n1",type:"EDITOR_REQUEST_AVAILABLE",title:"New editing job",body:"A job is ready.",linkUrl:null,read:false,createdAt:"2026-09-07T10:00:00Z"};
let read=false;
let patch:()=>Promise<Response>;
let count:()=>Promise<Response>;
const response=(body:unknown,status=200)=>Promise.resolve(new Response(JSON.stringify(body),{status}));
const fetchMock=vi.fn();
let poll:()=>void;
beforeEach(()=>{
 nav.path="/editor";nav.push.mockReset();read=false;
 patch=async()=>{read=true;return new Response('{"ok":true}');};
 count=()=>response({unread:read?0:1});
 fetchMock.mockReset().mockImplementation((url:string,init?:RequestInit)=>init?.method==="PATCH"?patch():url.includes("/count")?count():response([{...item,read}]));
 vi.stubGlobal("fetch",fetchMock);
 vi.spyOn(globalThis,"setInterval").mockImplementation(((fn:()=>void, delay:number)=>{if(delay===30_000)poll=fn;return 1;}) as any);
 vi.spyOn(globalThis,"clearInterval").mockImplementation(()=>{});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
async function open(){render(<NotificationInbox/>);await waitFor(()=>expect(screen.getByRole("button",{name:"Notifications"})).toHaveTextContent("1"));fireEvent.click(screen.getByRole("button",{name:"Notifications"}));await screen.findByText(item.title);}
describe("notification read persistence",()=>{
 it.each([403,500])("does not show a successful mark-all on HTTP %s and allows retry",async status=>{
  patch=()=>response({error:"refused"},status);await open();fireEvent.click(screen.getByRole("button",{name:"Mark all read"}));
  await screen.findByRole("alert");expect(screen.getByRole("button",{name:"Notifications"})).toHaveTextContent("1");
  expect(screen.getByRole("button",{name:"Mark all read"})).toBeEnabled();
  patch=async()=>{read=true;return new Response('{"ok":true}');};fireEvent.click(screen.getByRole("button",{name:"Mark all read"}));
  await waitFor(()=>expect(screen.queryByRole("button",{name:"Mark all read"})).toBeNull());
 });
 it("does not mark an individual item read on a failed save",async()=>{
  patch=()=>response({error:"refused"},403);await open();fireEvent.click(screen.getByRole("button",{name:/New editing job/}));
  await screen.findByRole("alert");expect(screen.getByRole("button",{name:"Notifications"})).toHaveTextContent("1");
 });
 it.each(["/editor","/posts/create"])("persists a successful mark-all across polling and remount on %s",async path=>{
  nav.path=path;const view=render(<NotificationInbox/>);await waitFor(()=>expect(screen.getByRole("button",{name:"Notifications"})).toHaveTextContent("1"));fireEvent.click(screen.getByRole("button",{name:"Notifications"}));await screen.findByText(item.title);fireEvent.click(screen.getByRole("button",{name:"Mark all read"}));
  await waitFor(()=>expect(read).toBe(true));await act(async()=>poll());
  expect(screen.getByRole("button",{name:"Notifications"})).not.toHaveTextContent("1");view.unmount();render(<NotificationInbox/>);await act(async()=>{});
  expect(screen.getByRole("button",{name:"Notifications"})).not.toHaveTextContent("1");
 });
 it("ignores a count response started before the successful read",async()=>{
  await open();let resolve!: (value:Response)=>void;count=()=>new Promise(r=>resolve=r);act(()=>{poll();});
  fireEvent.click(screen.getByRole("button",{name:"Mark all read"}));await waitFor(()=>expect(screen.queryByRole("button",{name:"Mark all read"})).toBeNull());
  await act(async()=>resolve(new Response('{"unread":1}')));
  expect(screen.getByRole("button",{name:"Notifications"})).not.toHaveTextContent("1");
 });
 it("sends only one pending write on rapid repeated clicks",async()=>{
  let resolve!:(value:Response)=>void;patch=()=>new Promise(r=>resolve=r);await open();const button=screen.getByRole("button",{name:"Mark all read"});fireEvent.click(button);fireEvent.click(button);
  expect(fetchMock.mock.calls.filter(([,init])=>init?.method==="PATCH")).toHaveLength(1);
  await act(async()=>resolve(new Response('{"ok":true}')));
 });
});
describe("unread-count polling in a hidden tab",()=>{
 let state:DocumentVisibilityState="visible";
 beforeEach(()=>{state="visible";Object.defineProperty(document,"visibilityState",{configurable:true,get:()=>state});});
 const counts=()=>fetchMock.mock.calls.filter(([url])=>String(url).includes("/count")).length;
 it("reads the count on every 4th hidden tick (120 s), and re-reads it on return",async()=>{
  let now=1_000_000;vi.spyOn(Date,"now").mockImplementation(()=>now);
  const tick=async()=>{now+=30_000;await act(async()=>poll());};
  render(<NotificationInbox/>);await waitFor(()=>expect(counts()).toBe(1));
  state="hidden";document.dispatchEvent(new Event("visibilitychange"));
  await tick();await tick();await tick();expect(counts()).toBe(1);
  await tick();expect(counts()).toBe(2); // 120 s: the chime still reaches a background tab
  now+=60_000;state="visible";await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
  expect(counts()).toBe(3);
  await tick();expect(counts()).toBe(4);
 });
 it("returning to the tab right after a read does not read the count twice",async()=>{
  let now=1_000_000;vi.spyOn(Date,"now").mockImplementation(()=>now);
  render(<NotificationInbox/>);await waitFor(()=>expect(counts()).toBe(1));
  state="hidden";document.dispatchEvent(new Event("visibilitychange"));
  now+=2_000;state="visible";await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
  expect(counts()).toBe(1);
 });
});
