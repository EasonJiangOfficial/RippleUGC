import type { DiscordChannel } from "./rest";
import type { ProvisionedChannelKind } from "./channel-plan";
/** Keep valid manual names. Fix only the wrong purpose prefix, never a person's
 * chosen slug, and never infer ownership from a name. No ACL field is returned. */
export function roomPurposePatch(room: DiscordChannel, input: {guildId:string;discordUserId:string;kind:ProvisionedChannelKind;isEditor:boolean;categoryIds:readonly string[];availableCategoryId:string|null}): {name?:string;parent_id?:string;lock_permissions?:false} | null {
 if(room.guild_id!==input.guildId||room.type!==0||!room.permission_overwrites?.some(o=>o.type===1&&o.id===input.discordUserId))return null;
 const prefix=input.isEditor?"editor":input.kind;
 const patch:{name?:string;parent_id?:string;lock_permissions?:false}={};
 if(room.name&&!room.name.startsWith(prefix+"-")&&/^(editor|editing|support)-/.test(room.name))patch.name=room.name.replace(/^(editor|editing|support)-/,prefix+"-");
 if(!input.categoryIds.includes(room.parent_id??"")&&input.availableCategoryId){patch.parent_id=input.availableCategoryId;patch.lock_permissions=false;}
 return Object.keys(patch).length?patch:null;
}
