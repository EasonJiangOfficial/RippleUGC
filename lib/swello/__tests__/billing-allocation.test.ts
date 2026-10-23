import { expect, it } from "vitest";
import { buildSwelloBillingAllocation, readSwelloBillingAllocation } from "../billing-allocation";
const targets = [{ accountMappingId: "ig", platform: "INSTAGRAM", facebookCrosspost: true }, { accountMappingId: "tt", platform: "TIKTOK" }, { accountMappingId: "yt", platform: "YOUTUBE" }];
it("prices Facebook as an additional half-credit without another remote target", () => {
 const billing = buildSwelloBillingAllocation(targets);
 expect(billing.targetCredits).toEqual({ ig: 1, tt: 0.5, yt: 0.5 });
 expect(readSwelloBillingAllocation({ required: 2, billing }, targets)).toEqual(billing.targetCredits);
 expect(4 + Object.values(billing.targetCredits).reduce((a,b)=>a+b,0)).toBe(6);
});
it.each([false, undefined])("does not charge disabled/missing Facebook choice %s", facebookCrosspost => {
 expect(buildSwelloBillingAllocation([{ ...targets[0], facebookCrosspost }, ...targets.slice(1)]).targetCredits).toEqual({ ig: 0.5, tt: 0.5, yt: 0.5 });
});
it("preserves historical three-target charge/refund allocation even with Facebook on", () => {
 expect(readSwelloBillingAllocation({ required: 1.5 }, targets)).toEqual({ ig: 0.5, tt: 0.5, yt: 0.5 });
});
it.each([1, 3, 6])("rejects a repriced legacy total of %s rather than granting new dispatch authority", required => {
 expect(readSwelloBillingAllocation({ required }, targets)).toBeNull();
});
it.each([
 { version: 99, rateVersion: 3, targetCredits: { ig: 1, tt: 0.5, yt: 0.5 } },
 { version: 1, rateVersion: 3, targetCredits: { ig: 0.5, tt: 1, yt: 0.5 } },
 { version: 1, rateVersion: 3, targetCredits: { ig: 1, tt: 0.5 } },
])("rejects malformed or repriced allocation %j", billing => {
 expect(readSwelloBillingAllocation({ required: 2, billing }, targets)).toBeNull();
});
it("rejects a stamped total differing from the allocations",()=>{
 expect(readSwelloBillingAllocation({required:1.5,billing:buildSwelloBillingAllocation(targets)},targets)).toBeNull();
});
// M1: stamps written while Snapchat cost 0 (before 2026-10-19) must keep parsing
// across the deploy, or their paid siblings' refunds and cancels break.
const mixed = [{ accountMappingId: "ig", platform: "INSTAGRAM" }, { accountMappingId: "sc", platform: "SNAPCHAT" }];
it("reads an old mixed stamp that gave Snapchat a 0 share", () => {
 expect(readSwelloBillingAllocation({ required: 0.5, billing: { version: 1, rateVersion: 3, targetCredits: { ig: 0.5, sc: 0 } } }, mixed)).toEqual({ ig: 0.5, sc: 0 });
});
it("reads an old Snapchat-only stamp that required 0", () => {
 expect(readSwelloBillingAllocation({ required: 0, billing: { version: 1, rateVersion: 3, targetCredits: { sc: 0 } } }, [mixed[1]])).toEqual({ sc: 0 });
});
it("reads an old pre-funded legacy stamp that charged Snapchat nothing", () => {
 expect(readSwelloBillingAllocation({ required: 0.5 }, mixed)).toEqual({ ig: 0.5, sc: 0 });
});
it("still reads the new 0.5 Snapchat share, and still rejects a 0 share on a non-Snapchat target", () => {
 expect(readSwelloBillingAllocation({ required: 1, billing: buildSwelloBillingAllocation(mixed) }, mixed)).toEqual({ ig: 0.5, sc: 0.5 });
 expect(readSwelloBillingAllocation({ required: 0.5, billing: { version: 1, rateVersion: 3, targetCredits: { ig: 0, sc: 0.5 } } }, mixed)).toBeNull();
});
