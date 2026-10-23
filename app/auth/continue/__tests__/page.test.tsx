import { beforeEach, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({session:vi.fn(),resolve:vi.fn(),redirect:vi.fn((url:string)=>{throw new Error(`redirect:${url}`);})}));
vi.mock("next-auth",()=>({getServerSession:f.session}));
vi.mock("next/navigation",()=>({redirect:f.redirect}));
vi.mock("@/lib/auth",()=>({authOptions:{}}));
vi.mock("@/lib/auth/login-continuation",()=>({resolveServerLoginDestination:f.resolve}));
vi.mock("../RetryLoginCheck",()=>({RetryLoginCheck:()=>null}));
import Page from "../page";
beforeEach(()=>{vi.resetAllMocks();f.redirect.mockImplementation(url=>{throw new Error(`redirect:${url}`);});f.session.mockResolvedValue({user:{id:"u1"}});f.resolve.mockResolvedValue("/pricing/decide");});
it("redirects only after the authenticated server result",async()=>{await expect(Page({searchParams:Promise.resolve({next:"/community-view/c1"})})).rejects.toThrow("redirect:/pricing/decide");expect(f.resolve).toHaveBeenCalledWith("u1","/community-view/c1");});
it("keeps a failed check on the retry surface instead of following callback",async()=>{f.resolve.mockRejectedValue(new Error("db down"));expect(await Page({searchParams:Promise.resolve({next:"/community-view/c1"})})).toBeTruthy();expect(f.redirect).not.toHaveBeenCalled();});
it("sends unauthenticated visitors back to login with only a safe callback",async()=>{f.session.mockResolvedValue(null);await expect(Page({searchParams:Promise.resolve({next:"https://evil.example"})})).rejects.toThrow("redirect:/login?callbackUrl=%2Fposts%2Fcreate");expect(f.resolve).not.toHaveBeenCalled();});

it("keeps a failed session read on the same retry surface",async()=>{f.session.mockRejectedValue(new Error("session down"));expect(await Page({searchParams:Promise.resolve({})})).toBeTruthy();expect(f.redirect).not.toHaveBeenCalled();expect(f.resolve).not.toHaveBeenCalled();});
