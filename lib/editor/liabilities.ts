import { prisma } from "@/lib/prisma";

export interface EditorLiability {
  editorUserId: string;
  name: string | null;
  email: string;
  recordedCents: number;
  paidCents: number;
  outstandingCents: number;
  reservedCents: number;
  availableCents: number;
}
export interface EditorLiabilities {
  totals: Omit<EditorLiability, "editorUserId" | "name" | "email">;
  editors: EditorLiability[];
}

/** Complete ledger aggregates, independent of the paginated activity tables.
 * Requested withdrawals are part of outstanding, never added to it again.
 * Repeatable-read makes all three aggregates describe the same snapshot.
 */
export async function getEditorLiabilities(): Promise<EditorLiabilities> {
  return prisma.$transaction(async tx => {
    const [earnings, withdrawals] = await Promise.all([
      tx.editorEarning.groupBy({ by: ["editorUserId", "status"], where: { status: { in: ["RECORDED", "PAID"] } }, _sum: { amountCents: true } }),
      tx.editorWithdrawalRequest.groupBy({ by: ["editorUserId", "status"], where: { status: { in: ["REQUESTED", "SETTLED"] } }, _sum: { amountCents: true } }),
    ]);
    const ids = [...new Set([...earnings, ...withdrawals].map(row => row.editorUserId))];
    const users = await tx.user.findMany({where:{id:{in:ids}},select:{id:true,name:true,email:true}});
    const editors = users.map(user => {
      const earned = (status: string) => earnings.find(row => row.editorUserId === user.id && row.status === status)?._sum.amountCents ?? 0;
      const withdrawn = (status: string) => withdrawals.find(row => row.editorUserId === user.id && row.status === status)?._sum.amountCents ?? 0;
      const recordedCents = earned("RECORDED");
      const settled = withdrawn("SETTLED");
      const outstandingCents = Math.max(0, recordedCents - settled);
      const reservedCents = Math.min(outstandingCents, withdrawn("REQUESTED"));
      return {editorUserId:user.id,name:user.name,email:user.email,recordedCents,paidCents:earned("PAID")+settled,outstandingCents,reservedCents,availableCents:outstandingCents-reservedCents};
    }).sort((a,b) => b.outstandingCents-a.outstandingCents || a.editorUserId.localeCompare(b.editorUserId));
    const totals = editors.reduce((sum,row) => ({recordedCents:sum.recordedCents+row.recordedCents,paidCents:sum.paidCents+row.paidCents,outstandingCents:sum.outstandingCents+row.outstandingCents,reservedCents:sum.reservedCents+row.reservedCents,availableCents:sum.availableCents+row.availableCents}),{recordedCents:0,paidCents:0,outstandingCents:0,reservedCents:0,availableCents:0});
    return {totals,editors};
  }, {isolationLevel:"RepeatableRead"});
}
