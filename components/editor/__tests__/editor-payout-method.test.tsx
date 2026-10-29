// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { EditorPayoutDestinationCard } from "../EditorPayoutDestinationCard";
import { openOptions, selectedText } from "@/__tests__/helpers/select-field";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it("Wise requires its own email and sends only the selected method and entered address",async()=>{
 const fetcher=vi.fn(async(_input: RequestInfo | URL, _init?: RequestInit)=>new Response(JSON.stringify({payoutMethod:"WISE",paypalEmailMasked:"wi****@example.com"})));
 vi.stubGlobal("fetch",fetcher);
 render(<EditorPayoutDestinationCard masked={null} onChanged={async()=>{}} onBanner={()=>{}}/>);
 expect(selectedText(screen.getByLabelText("Payment method"))).toBe("PayPal");
 expect(openOptions(screen.getByLabelText("Payment method")).map(o=>o.textContent)).toEqual(["PayPal","Wise"]);
 fireEvent.click(screen.getByRole("option",{name:"Wise"}));
 expect(selectedText(screen.getByLabelText("Payment method"))).toBe("Wise");
 const email=screen.getByLabelText("Your Wise email");
 expect(email).toHaveValue("");expect(email).toBeRequired();
 expect(screen.getByRole("button",{name:"Save"})).toBeDisabled();
 fireEvent.change(email,{target:{value:"wise@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Save"}));
 await waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());
 expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({payoutMethod:"WISE",payoutEmail:"wise@example.com"});
});
it("shows a stored Wise method and requires fresh entry when changing it",()=>{
 render(<EditorPayoutDestinationCard masked="wi****@example.com" payoutMethod="WISE" onChanged={async()=>{}} onBanner={()=>{}}/>);
 expect(screen.getByText(/Wise/)).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Change"}));
 expect(selectedText(screen.getByLabelText("Payment method"))).toBe("Wise");
 expect(screen.getByLabelText("Your Wise email")).toHaveValue("");
});
