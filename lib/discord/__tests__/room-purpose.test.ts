import {expect,it} from "vitest";
import {roomPurposePatch} from "../room-purpose";
const room={id:"room",guild_id:"guild",type:0,name:"editing-person-1234",parent_id:"creator",permission_overwrites:[{id:"member",type:1 as const,allow:"1024",deny:"0"}]};
const input={guildId:"guild",discordUserId:"member",kind:"editing" as const,isEditor:true,categoryIds:["staff"],availableCategoryId:"staff"};
it("distinguishes staff editor rooms, moves without syncing ACLs",()=>{expect(roomPurposePatch(room,input)).toEqual({name:"editor-person-1234",parent_id:"staff",lock_permissions:false});});
it("preserves a valid manual editor name and staff placement",()=>{expect(roomPurposePatch({...room,name:"editor-custom",parent_id:"staff"},input)).toBeNull();});
it("moves creator support separately from editing and staff",()=>{expect(roomPurposePatch({...room,name:"support-person",parent_id:"staff"},{...input,isEditor:false,kind:"support",categoryIds:["support"],availableCategoryId:"support"})).toEqual({parent_id:"support",lock_permissions:false});});
it.each([{guild_id:"other"},{type:4},{permission_overwrites:[]}])("refuses unknown ownership %j",patch=>{expect(roomPurposePatch({...room,...patch},input)).toBeNull();});
it("keeps existing placement if the destination is full",()=>{expect(roomPurposePatch({...room,name:"editor-person"},{...input,availableCategoryId:null})).toBeNull();});
