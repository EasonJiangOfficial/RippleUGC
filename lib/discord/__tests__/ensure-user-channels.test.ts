import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ config:vi.fn(), user:vi.fn(), seat:vi.fn(), member:vi.fn(), list:vi.fn(), capacity:vi.fn(), provision:vi.fn() }));
vi.mock("@/lib/prisma",()=>({prisma:{user:{findUnique:m.user},brandTeamMember:{findFirst:m.seat}}}));
vi.mock("@/lib/discord/community-config",()=>({getDiscordProvisioningConfig:m.config}));
vi.mock("@/lib/discord/rest",()=>({fetchGuildMember:m.member,listGuildChannels:m.list}));
vi.mock("@/lib/discord/capacity",()=>({buildChannelCapacity:m.capacity}));
vi.mock("@/lib/discord/provisioning",()=>({provisionMemberChannels:m.provision}));
import { ensureUserDiscordChannels } from "../ensure-user-channels";
beforeEach(()=>{
 vi.clearAllMocks();
 m.config.mockReturnValue({configured:true,value:{botToken:"fixture-token",guildId:"fixture-guild"}});
 m.user.mockResolvedValue({discordUserId:"123456789012345678"});m.seat.mockResolvedValue(null);
 m.member.mockResolvedValue({ok:true,value:{user:{id:"123456789012345678"}}});
 m.list.mockResolvedValue({ok:true,value:[]});m.capacity.mockReturnValue({fixture:true});m.provision.mockResolvedValue({status:"created"});
});
it("uses the existing linked identity and fresh provisioning eligibility without requiring OAuth again",async()=>{
 await ensureUserDiscordChannels("creator");
 expect(m.user).toHaveBeenCalledWith({where:{id:"creator"},select:{discordUserId:true}});
 expect(m.member).toHaveBeenCalledWith("fixture-token","fixture-guild","123456789012345678");
 expect(m.provision).toHaveBeenCalledWith(expect.any(Object),{user:{id:"123456789012345678"}},expect.any(Date),new Map(),2,{fixture:true});
 expect(m.provision.mock.calls[0]).toHaveLength(6); // Never pass pre-claim eligibility snapshots.
});
it("does not fabricate an account link or join for an unlinked user",async()=>{
 m.user.mockResolvedValue({discordUserId:null});await ensureUserDiscordChannels("creator");
 expect(m.member).not.toHaveBeenCalled();expect(m.provision).not.toHaveBeenCalled();
});
it("preserves editor classification on the shared provisioning path",async()=>{
 m.seat.mockResolvedValue({id:"editor-seat"});await ensureUserDiscordChannels("editor");
 expect(m.provision.mock.calls[0][3]).toEqual(new Map([["123456789012345678","editor"]]));
});
it("leaves a departed Discord member for the explicit reconnect flow",async()=>{
 m.member.mockResolvedValue({ok:false,failure:{kind:"not-found"}});await ensureUserDiscordChannels("creator");
 expect(m.provision).not.toHaveBeenCalled();
});
it("does not undo the accepted trial if Discord is unavailable",async()=>{
 const log=vi.spyOn(console,"error").mockImplementation(()=>{});
 m.member.mockRejectedValueOnce(new Error("private provider detail"));
 await expect(ensureUserDiscordChannels("creator")).resolves.toBeUndefined();
 expect(log).toHaveBeenCalledWith("[discord/trial] Channel repair failed; the member sweep will retry.");log.mockRestore();
});
