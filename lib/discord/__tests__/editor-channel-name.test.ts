import { expect, it } from "vitest";
import { buildChannelCreatePayload } from "../channel-plan";
const base = {guildId:"100000000000000001",discordUserId:"200000000000006038",displayName:"Editor Person",staffRoleIds:["300000000000000001"],editorRoleId:"400000000000000001",categoryId:"500000000000000001"};
it("marks an editor's private staff room editor-, without granting fellow editors access",()=>{
 const p=buildChannelCreatePayload({...base,kind:"editing",isRippleEditor:true});
 expect(p.name).toBe("editor-editor-person-6038");expect(p.parent_id).toBe(base.categoryId);
 expect(p.permission_overwrites.some(o=>o.id===base.editorRoleId)).toBe(false);
});
it("keeps creator editing- and support- purposes distinct",()=>{
 const editing=buildChannelCreatePayload({...base,kind:"editing",isRippleEditor:false});
 expect(editing.name).toBe("editing-editor-person-6038");expect(editing.permission_overwrites.some(o=>o.id===base.editorRoleId)).toBe(true);
 const support=buildChannelCreatePayload({...base,kind:"support",isRippleEditor:false});
 expect(support.name).toBe("support-editor-person-6038");expect(support.permission_overwrites.some(o=>o.id===base.editorRoleId)).toBe(false);
});
