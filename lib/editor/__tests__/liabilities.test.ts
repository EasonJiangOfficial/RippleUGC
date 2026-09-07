import { expect, it, vi } from "vitest";
const db=vi.hoisted(()=>({earnings:vi.fn(),withdrawals:vi.fn(),users:vi.fn(),tx:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:db.tx}}));
import {getEditorLiabilities} from "../liabilities";
it("keeps pending inside owed and sums the full grouped ledger across editors",async()=>{
 db.earnings.mockResolvedValue([{editorUserId:"a",status:"RECORDED",_sum:{amountCents:10000}},{editorUserId:"a",status:"PAID",_sum:{amountCents:300}},{editorUserId:"b",status:"RECORDED",_sum:{amountCents:5000}}]);
 db.withdrawals.mockResolvedValue([{editorUserId:"a",status:"SETTLED",_sum:{amountCents:2000}},{editorUserId:"a",status:"REQUESTED",_sum:{amountCents:1500}}]);
 db.users.mockResolvedValue([{id:"a",name:"Editor A",email:"a@example.invalid"},{id:"b",name:"Editor B",email:"b@example.invalid"}]);
 db.tx.mockImplementation(fn=>fn({editorEarning:{groupBy:db.earnings},editorWithdrawalRequest:{groupBy:db.withdrawals},user:{findMany:db.users}}));
 expect((await getEditorLiabilities()).totals).toEqual({recordedCents:15000,paidCents:2300,outstandingCents:13000,reservedCents:1500,availableCents:11500});
 expect(db.earnings.mock.calls[0][0]).not.toHaveProperty("take");
 expect(db.withdrawals.mock.calls[0][0]).not.toHaveProperty("take");
 expect(db.tx).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"RepeatableRead"});
});
