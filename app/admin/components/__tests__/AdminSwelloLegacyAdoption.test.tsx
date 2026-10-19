// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminSwelloLegacyAdoption from "../AdminSwelloLegacyAdoption";
afterEach(()=>vi.unstubAllGlobals());
it("requires a successful unchanged preview before apply and never guesses IDs",async()=>{
 const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({dryRun:true,campaignId:"c",remoteCreatorId:19,accounts:[{connectedAccountId:"local",remoteAccountId:470,platform:"INSTAGRAM",outcome:"would_adopt"}]})});vi.stubGlobal("fetch",fetcher);
 render(<AdminSwelloLegacyAdoption campaignId="c" creatorUserId="u" remoteCreatorId={19} onApplied={()=>{}} />);
 expect(screen.getByRole("button",{name:"Apply reviewed selection"})).toBeDisabled();
 fireEvent.change(screen.getByLabelText("Instagram Ripple account ID"),{target:{value:"local"}});
 fireEvent.change(screen.getByLabelText("Instagram Posting-service account ID"),{target:{value:"470"}});
 fireEvent.click(screen.getByRole("button",{name:"Preview account adoption"}));
 await waitFor(()=>expect(screen.getByRole("button",{name:"Apply reviewed selection"})).not.toBeDisabled());
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({adoptionMode:"preview",accounts:[{connectedAccountId:"local",remoteAccountId:470,platform:"INSTAGRAM"}]});
 fireEvent.change(screen.getByLabelText("Instagram Posting-service account ID"),{target:{value:"471"}});
 expect(screen.getByRole("button",{name:"Apply reviewed selection"})).toBeDisabled();
});
it("keeps apply disabled after an unsuccessful preview",async()=>{
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:false,json:async()=>({code:"LOCAL_IDENTITY_CONFLICT"})}));
 render(<AdminSwelloLegacyAdoption campaignId="c" creatorUserId="u" remoteCreatorId={19} onApplied={()=>{}} />);
 fireEvent.change(screen.getByLabelText("Instagram Ripple account ID"),{target:{value:"local"}});
 fireEvent.change(screen.getByLabelText("Instagram Posting-service account ID"),{target:{value:"470"}});
 fireEvent.click(screen.getByRole("button",{name:"Preview account adoption"}));
 expect(await screen.findByRole("alert")).toBeTruthy();
 expect(screen.getByRole("button",{name:"Apply reviewed selection"})).toBeDisabled();
});
it("offers a Snapchat row (labelled by name, not the enum) and posts a SNAPCHAT selection",async()=>{
 const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({dryRun:true,campaignId:"c",remoteCreatorId:19,accounts:[{connectedAccountId:"snap-local",remoteAccountId:747,platform:"SNAPCHAT",outcome:"would_adopt"}]})});vi.stubGlobal("fetch",fetcher);
 render(<AdminSwelloLegacyAdoption campaignId="c" creatorUserId="u" remoteCreatorId={19} onApplied={()=>{}} />);
 expect(screen.getByText("Snapchat",{selector:"legend"})).toBeTruthy();
 expect(screen.queryByText("SNAPCHAT")).toBeNull();
 fireEvent.change(screen.getByLabelText("Snapchat Ripple account ID"),{target:{value:"snap-local"}});
 fireEvent.change(screen.getByLabelText("Snapchat Posting-service account ID"),{target:{value:"747"}});
 fireEvent.click(screen.getByRole("button",{name:"Preview account adoption"}));
 await waitFor(()=>expect(screen.getByRole("button",{name:"Apply reviewed selection"})).not.toBeDisabled());
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({adoptionMode:"preview",accounts:[{connectedAccountId:"snap-local",remoteAccountId:747,platform:"SNAPCHAT"}]});
});
