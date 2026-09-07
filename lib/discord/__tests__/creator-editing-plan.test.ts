import { describe, it, expect } from "vitest";
import { isCreatorEditingEntitled, NEW_CREATOR_EDITING_PRICES } from "../creator-editing-plan";
const now = new Date("2026-09-07T12:00:00Z");
const user = { role:"CREATOR", plan:"MAX", stripeSubscriptionId:"sub_paid", stripePriceId:NEW_CREATOR_EDITING_PRICES.MAX[0] };
describe("new paid or accepted creator editing access",()=>{
 it.each(Object.entries(NEW_CREATOR_EDITING_PRICES).flatMap(([plan,prices])=>prices.map(stripePriceId=>({plan,stripePriceId}))))("admits verified new paid price %j before rollout markers existed",p=>expect(isCreatorEditingEntitled({...user,...p},now)).toBe(true));
 it.each([{stripePriceId:"price_legacy"},{stripeSubscriptionId:"admin-override"},{stripeSubscriptionId:null},{plan:"LITE"},{plan:"ADMIN"},{isCoachingAccount:true},{role:"VA",isCreatorEnabled:true},{planExpiresAt:now}])("refuses legacy, unpaid or excluded seat %j",p=>expect(isCreatorEditingEntitled({...user,...p},now)).toBe(false));
 it("offers alone or native MAX trial do not confer the new room",()=>{
  expect(isCreatorEditingEntitled({...user,stripeSubscriptionId:null,creatorTrialOfferAt:now},now)).toBe(false);
 });
 it("accepted trial wins over stored Lite/legacy billing until exact seven-day boundary",()=>{
  const u={...user,plan:"LITE",stripePriceId:"old",creatorTrialAcceptedAt:now};
  expect(isCreatorEditingEntitled(u,new Date(now.getTime()+604800000-1))).toBe(true);
  expect(isCreatorEditingEntitled(u,new Date(now.getTime()+604800000))).toBe(false);
  expect(isCreatorEditingEntitled({...u,creatorTrialCompletedAt:now},now)).toBe(false);
 });
});
