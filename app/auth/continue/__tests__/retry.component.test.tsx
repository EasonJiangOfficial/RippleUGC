// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
const refresh=vi.hoisted(()=>vi.fn());
vi.mock("next/navigation",()=>({useRouter:()=>({refresh})}));
import { RetryLoginCheck } from "../RetryLoginCheck";
it("retries the server check and does not expose a callback bypass",async()=>{
 render(<RetryLoginCheck/>);expect(screen.getByRole("alert").textContent).toContain("couldn't check your trial offer");
 expect(screen.queryByRole("link")).toBeNull();
 await userEvent.setup().click(screen.getByRole("button",{name:"Try again"}));expect(refresh).toHaveBeenCalledOnce();
});
