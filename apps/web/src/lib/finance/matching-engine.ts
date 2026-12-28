import { lockFinancePosting } from '@/lib/db/finance-posting-access'
import { qualifyDesignerBonusInTx } from '@/lib/db/designer-bonus'
import { enqueueDesignerBonusReconcile, processPendingFinanceOutboxAfterCommit } from '@/lib/db/finance-outbox'
import { vladivostokBusinessPeriod } from './business-date'
/**
 * Matching engine — авто-сверка банк-транзакций со счетами/контрагентами (FIN-02).
 *
 * Для исходящих операций ищет поставщика по ИНН и возможный счёт по сумме.
 * Результат поиска записывается как предложение. Операцию проводит пользователь.
 */

import { prisma } from '@/lib/db/prisma';
import type { Prisma } from '@prisma/client';
import { syncInvoiceCashflow } from '@/lib/db/cashflow-realization';
import { lockProjectPayment, stageNetAppliedKopecks } from '@/lib/db/project-payments';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors';
import { canViewAllProjects } from '@/lib/auth/roles';
import type { SessionUser } from '@/lib/auth/session';
import { bankKopecks,bankStoredAmount } from './bank-money';
import { fromKopecks } from './money';
import { supplierBalance } from './debt-balance';
import { bankExternalId,bankRowsOverlap } from './bank-identity';
import { executeTrustedReceipt } from '@/lib/db/trusted-receipt-execution';

export interface MatchResult {
  bankTransactionId: string;
  matched: boolean;
  confidence: number;
  method: string;
  invoiceId: string | null;
  counterpartyId: string | null;
  matchedBy: string | null;
  candidateInvoiceIds?: string[];
}

export interface MatchSummary {
  total: number;
  matched: number;
  unmatched: number;
  results: MatchResult[];
}

/** Pure candidate selection: exact remaining balance, no amount tolerance.
 * A partial payment can only be a weak/manual candidate; no automatic allocation.
 */
export function chooseInvoiceCandidate(amount:bigint, invoices:readonly {id:string;totalAmount:unknown;status?:string;paidAt?:Date|null;Transaction:readonly {amount:unknown}[];offsetKopecks?:bigint}[], supplierKnown:boolean) {
  const available=invoices.flatMap(invoice=>{
    const b=supplierBalance(invoice);
    return b.outstanding>0n&&!b.paymentMarkerMismatch?[{id:invoice.id,remaining:b.outstanding}]:[];
  });
  const exact=available.filter(i=>i.remaining===amount).map(i=>i.id).sort();
  const partial=supplierKnown?available.filter(i=>i.remaining>amount).map(i=>i.id).sort():[];
  const candidateInvoiceIds=exact.length?exact:partial;
  const ambiguous=candidateInvoiceIds.length>1;
  return {invoiceId:exact.length===1?exact[0]:null,candidateInvoiceIds,
    confidence:ambiguous?0:exact.length===1?(supplierKnown?1:0.5):partial.length===1?0.4:0,
    method:ambiguous?'ambiguous':exact.length===1?(supplierKnown?'inn+remaining':'remaining'):partial.length===1?'partial_manual':'no_exact_remaining'};
}

/** Each attempt locks the bank row and records a proposal at most once.
 * Repeated unmatched attempts replay the recorded decision, not a second audit.
 */
export async function matchBankTransactions(statementId:string):Promise<MatchSummary>{
  if(!await prisma.bankStatement.findUnique({where:{id:statementId}}))throw new NotFoundError('Bank statement not found');
  const bankTxns=await prisma.bankTransaction.findMany({where:{statementId,direction:'outgoing',matchingStatus:{in:['unmatched','suggested']}},select:{id:true},orderBy:{id:'asc'}});
  const results:MatchResult[]=[];
  for(const {id} of bankTxns){
    const result=await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "BankTransaction" WHERE id=${id} FOR UPDATE`;
      const bt=await tx.bankTransaction.findUnique({where:{id}});
      if(!bt||!['unmatched','suggested'].includes(bt.matchingStatus))return null;
      const previous=await tx.transactionMatchingAudit.findFirst({where:{bankTransactionId:id,method:{not:'operator_confirmation'}},orderBy:[{createdAt:'desc'},{id:'desc'}]});
      if(previous){
        let details:{candidateInvoiceIds?:string[];counterpartyId?:string|null}={};
        try{details=JSON.parse(previous.notes??'{}')??{}}catch{/* historical text audit */}
        return {bankTransactionId:id,matched:bt.matchingStatus==='suggested',confidence:Number(previous.confidenceScore),method:previous.method,invoiceId:previous.invoiceId,counterpartyId:details.counterpartyId??null,matchedBy:previous.matchedBy,...(details.candidateInvoiceIds?{candidateInvoiceIds:details.candidateInvoiceIds}:{})};
      }
      const suppliers=bt.counterpartyInn?await tx.counterparty.findMany({where:{inn:bt.counterpartyInn,deletedAt:null},select:{id:true},orderBy:{id:'asc'}}):[];
      const supplier=suppliers.length===1?suppliers[0]:null;
      const amount=bankKopecks(bt.amount);
      const invoices=amount>0n&&suppliers.length<2?await tx.invoice.findMany({
        where:{status:{not:'cancelled'},Project:{deletedAt:null},...(supplier?{supplierId:supplier.id}:{}),totalAmount:{gte:bankStoredAmount(amount)}},
        select:{id:true,totalAmount:true,status:true,paidAt:true,Transaction:{where:{type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}}},
      }):[];
      const offsetRows=invoices.length?await tx.financeCreditMovement.groupBy({by:['targetInvoiceId'],where:{targetInvoiceId:{in:invoices.map(i=>i.id)},targetType:'INVOICE',kind:'OFFSET'},_sum:{amountKopecks:true}}):[];
      const offsets=new Map(offsetRows.map(r=>[r.targetInvoiceId,r._sum.amountKopecks??0n]));
      const invoiceViews=invoices.map(invoice=>({...invoice,offsetKopecks:offsets.get(invoice.id)??0n}));
      const selection=suppliers.length>1?{invoiceId:null,candidateInvoiceIds:[],confidence:0,method:'ambiguous_supplier'}:chooseInvoiceCandidate(amount,invoiceViews,!!supplier);
      const matched=selection.confidence===1&&!!selection.invoiceId;
      const matchedBy=supplier?(matched?'ИНН '+bt.counterpartyInn+' + точный остаток':'ИНН '+bt.counterpartyInn):null;
      const reason=selection.method==='ambiguous'||selection.method==='ambiguous_supplier'?'Несколько равноценных кандидатов':selection.method==='partial_manual'?'Возможная частичная оплата — требуется выбор счёта':'Нет однозначного точного остатка';
      await tx.transactionMatchingAudit.create({data:{id:randomUUID(),bankTransactionId:id,invoiceId:selection.invoiceId,confidenceScore:selection.confidence,method:selection.method,decision:matched?'auto':'manual',matchedBy,notes:JSON.stringify({reason:matched?'Предложение для ручного подтверждения':reason,candidateInvoiceIds:selection.candidateInvoiceIds,counterpartyId:supplier?.id??null})}});
      if(matched)await tx.bankTransaction.update({where:{id},data:{matchingStatus:'suggested'}});
      else if(!await tx.unresolvedTransaction.findFirst({where:{bankTransactionId:id,status:'open'}}))await tx.unresolvedTransaction.create({data:{id:randomUUID(),bankTransactionId:id,amount:bankStoredAmount(amount),reason,status:'open',updatedAt:new Date()}});
      return {bankTransactionId:id,matched,...selection,counterpartyId:supplier?.id??null,matchedBy};
    });
    if(result)results.push(result);
  }
  const matched=results.filter(r=>r.matched).length;
  return {total:results.length,matched,unmatched:results.length-matched,results};
}

/** Подтвердить банковскую операцию и её привязку в одной транзакции. */
export async function confirmMatch(
  bankTransactionId: string,
  options: { invoiceId?: string; projectPaymentId?: string },
  actor: SessionUser,
  sessionToken?: string,
): Promise<{ transactionId: string; replayed: boolean; projectId: string; stageOverpayment: number | null }> {
  if (process.env.AUTH_TRUSTED_PUBLIC_KEY && options.projectPaymentId && !options.invoiceId) {
    const bank = await prisma.bankTransaction.findUnique({ where: { id: bankTransactionId },
      include: { BankStatement: { select: { accountNumber: true } } } });
    if (!bank) throw new NotFoundError('Банковская операция не найдена.');
    if (bank.direction !== 'incoming') throw new ValidationError('Выберите счёт поставщика.');
    const stage = await prisma.projectPayment.findUnique({ where: { id: options.projectPaymentId }, select: { projectId: true } });
    if (!stage) throw new NotFoundError('Этап оплаты не найден.');
    const externalId = bankExternalId(bank.BankStatement.accountNumber, bank) ?? bank.id;
    const result = await executeTrustedReceipt<{ transactionId: string; replayed: boolean; projectId: string; stageOverpayment: number | null }>({
      endpoint: 'bank.confirm-receipt', projectId: stage.projectId, commandKey: `bank-receipt:${externalId}`,
      details: { bankTransactionId, stageId: options.projectPaymentId, amountKopecks: bankKopecks(bank.amount).toString(),
        transactionDate: bank.transactionDate.toISOString() },
    }, sessionToken);
    if (!result.replayed) await processPendingFinanceOutboxAfterCommit();
    return result;
  }
  const result = await prisma.$transaction(async (tx) => {
    actor = await lockFinancePosting(tx as unknown as Prisma.TransactionClient, actor.id)
    let bt = await tx.bankTransaction.findUnique({
      where: { id: bankTransactionId },
      include: { BankStatement: { select: { accountNumber: true } } },
    });
    if (!bt) throw new NotFoundError('Банковская операция не найдена.');
    if (bt.matchingStatus === 'ignored') throw new ConflictError('Операция исключена из сверки.');

    const outgoing = bt.direction === 'outgoing';
    if (!outgoing && bt.direction !== 'incoming') throw new ValidationError('Неизвестное направление платежа.');
    if (outgoing ? !options.invoiceId || options.projectPaymentId : !options.projectPaymentId || options.invoiceId) {
      throw new ValidationError(outgoing ? 'Выберите счёт поставщика.' : 'Выберите этап оплаты клиента.');
    }

    const account = bt.BankStatement.accountNumber;
    // Keep the legacy key (including when counterparty evidence is absent).
    const externalId = bankExternalId(account,bt) ?? bt.id;
    const receiptKey = `bank-receipt:${externalId}`;
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${externalId}, 0))`;
    await tx.$queryRaw`SELECT id FROM "BankTransaction" WHERE id=${bankTransactionId} FOR UPDATE`;
    bt=await tx.bankTransaction.findUnique({where:{id:bankTransactionId},include:{BankStatement:{select:{accountNumber:true}}}});
    if(!bt||bt.matchingStatus==='ignored')throw new ConflictError('Операция недоступна для сверки.');

    const invoice = outgoing ? await tx.invoice.findUnique({
      where: { id: options.invoiceId },
      include: { Project: { select: { managerId: true, deletedAt: true } } },
    }) : null;
    const stage = !outgoing ? await lockProjectPayment(tx as unknown as Prisma.TransactionClient,options.projectPaymentId!) : null;
    const target = invoice ?? stage;
    if (!target || target.Project.deletedAt) throw new NotFoundError('Счёт или этап оплаты не найден.');
    if (!canViewAllProjects(actor.roleCodes) && target.Project.managerId !== actor.id) {
      throw new NotFoundError('Счёт или этап оплаты не найден.');
    }

    const existingRows = await tx.transaction.findMany({
      where: { OR: [
        { source: 'import', externalId: { in: [bt.id, externalId] } },
        { source: 'client_receipt', externalId: receiptKey },
      ] },
      select: { id: true, projectId: true, invoiceId: true, paymentType: true, deletedAt: true, amount:true, type:true, date:true, status:true },take:2,
    });
    if(existingRows.length>1)throw new ConflictError('Найдены несколько финансовых фактов для банковской операции. Требуется сверка.');
    const existing=existingRows[0];
    if (existing && (existing.deletedAt || existing.status!=='confirmed' || existing.projectId !== target.projectId ||
      existing.invoiceId !== (invoice?.id ?? null) || existing.paymentType !== (stage?.paymentType ?? null))) {
      throw new ConflictError('Операция уже проведена с другими реквизитами.');
    }

    const now = new Date();
    const kopecks = bankKopecks(bt.amount);
    const amount=bankStoredAmount(kopecks);
    if (kopecks <= 0n) throw new ValidationError('Сумма операции должна быть положительной.');
    const type = outgoing ? 'expense' : 'income';
    let transactionId = existing?.id;
    let stageOverpayment:number|null=null;
    if(existing){
      const audit=await tx.transactionMatchingAudit.findFirst({where:{bankTransactionId,method:'operator_confirmation'},orderBy:{createdAt:'asc'}});
      if(!audit||audit.invoiceId!==(invoice?.id??null)||bankKopecks(existing.amount)!==kopecks||existing.type!==type||existing.date.getTime()!==bt.transactionDate.getTime()||
        (stage&&audit.notes?.split(';')[0]!==`Этап оплаты ${stage.id}`))
        throw new ConflictError('Найдена ранее проведённая операция с другим банковским идентификатором или этапом. Требуется сверка.');
      if(stage){
        const original=audit.notes?.match(/;overpaymentKopecks=(\d+)$/)?.[1];
        stageOverpayment=original!==undefined?fromKopecks(BigInt(original)):null;
      }
      return {transactionId:existing.id,replayed:true,projectId:target.projectId,stageOverpayment};
    }
    if(bt.matchingStatus==='matched')throw new ConflictError('Операция отмечена проведённой, но финансовый факт не найден. Требуется сверка.');
    // Historical duplicate rows with weak evidence cannot safely be allocated.
    const peers=await tx.bankTransaction.findMany({where:{id:{not:bt.id},transactionDate:bt.transactionDate,direction:bt.direction,OR:[{amount},...(bt.externalId?[{externalId:bt.externalId}]:[])]},include:{BankStatement:{select:{accountNumber:true}}}});
    if(peers.some(peer=>bankRowsOverlap(account,bt!,peer.BankStatement.accountNumber,peer)))throw new ConflictError('Найдены совпадающие банковские строки. Требуется ручная сверка дублей.');


    if (!transactionId) {
      const category = await tx.category.findFirst({
        where: { type, isActive:true },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      if (!category) throw new ConflictError('Добавьте в справочник категорию для этой операции.');

      if (invoice) {
        const [locked] = await tx.$queryRaw<Array<{ totalAmount: unknown; paidAt: Date | null; status: string; projectId: string; supplierId: string }>>`
          SELECT "totalAmount", "paidAt", "status", "projectId", "supplierId" FROM "Invoice" WHERE "id" = ${invoice.id} FOR UPDATE
        `;
        if (!locked || locked.status === 'cancelled') throw new ConflictError('Этот счёт недоступен для оплаты.');
        if (locked.projectId !== invoice.projectId || locked.supplierId !== invoice.supplierId) throw new ConflictError('Реквизиты счёта изменились. Повторите сверку.');
        const payments=await tx.transaction.findMany({where:{invoiceId:invoice.id,type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}});
        const offsetAgg=await tx.financeCreditMovement.aggregate({where:{targetInvoiceId:invoice.id,targetType:'INVOICE',kind:'OFFSET'},_sum:{amountKopecks:true}});
        const balance=supplierBalance({...locked,Transaction:payments,offsetKopecks:offsetAgg._sum.amountKopecks??0n});
        if(balance.paymentMarkerMismatch)throw new ConflictError('Отметка оплаты счёта не согласована с проводками. Требуется сверка.');
        const remainder=balance.outstanding;
        if(kopecks>remainder)throw new ConflictError(`Сумма банковской операции превышает остаток по счёту (${bankStoredAmount(remainder)} ₽). Операция сохранена в выписке без проведения; требуется решение по переплате.`);
        await tx.invoice.update({
          where: { id: invoice.id },
          data: { paidAt: kopecks === remainder ? bt.transactionDate : null },
        });
      }

      if (stage) await tx.financialCommand.create({ data: {
        idempotencyKey: receiptKey, commandType: 'CLIENT_RECEIPT', actorId: actor.id,
        scopeKind: 'PROJECT', scopeId: target.projectId, projectId: target.projectId,
        requestHash: JSON.stringify({ bankTransactionId, stageId: stage.id, amount: kopecks.toString() }),
      } })
      const transaction = await tx.transaction.create({
        data: {
          id: randomUUID(), projectId: target.projectId, categoryId: category.id,
          counterpartyId: invoice?.supplierId ?? null, invoiceId: invoice?.id ?? null,
          createdBy: actor.id, date: bt.transactionDate, amount, type, status: 'confirmed',
          description: bt.paymentPurpose ?? bt.counterpartyName ?? 'Импорт банк-выписки',
          source: stage ? 'client_receipt' : 'import', externalId: stage ? receiptKey : externalId, paymentMethod: 'bank', paymentType: stage?.paymentType,
          updatedAt: now,
        },
      });
      transactionId = transaction.id;
      if (invoice) await syncInvoiceCashflow(tx as unknown as Prisma.TransactionClient, invoice.id, transaction.id, actor.id, bt.transactionDate);

      if (stage) {
        const priorReceived=bankKopecks(stage.receivedAmount);
        const planned=bankKopecks(stage.plannedAmount);
        const offsets=(await stageNetAppliedKopecks(tx,[stage.id])).get(stage.id) ?? 0n;
        const remainder=planned-priorReceived-offsets;
        if(remainder<0n)throw new ConflictError('Некорректное покрытие этапа. Требуется сверка.');
        const applied=kopecks<remainder?kopecks:remainder;
        const excess=kopecks-applied;
        const received=priorReceived+applied;
        const paid=received+offsets>=planned;
        stageOverpayment=bankStoredAmount(excess);
        const period=vladivostokBusinessPeriod(bt.transactionDate);
        const cashDocumentId=randomUUID(), creditId=excess>0n?randomUUID():null;
        await tx.financeCashDocument.create({ data: {
          id:cashDocumentId, transactionId, projectId:stage.projectId, kind:'CLIENT_RECEIPT',
          counterpartyId:null, amountKopecks:kopecks, currency:'RUB', businessDate:period.businessDate,
          periodKey:period.periodKey, commandKey:receiptKey, createdBy:actor.id,
        } });
        if(creditId)await tx.financeCredit.create({ data: {
          id:creditId, kind:'CLIENT_OVERPAYMENT', projectId:stage.projectId, counterpartyId:null,
          originalKopecks:excess, remainingKopecks:excess, status:'OPEN', sourceCashDocumentId:cashDocumentId,
          commandKey:receiptKey, createdBy:actor.id,updatedAt:now,
        } });
        await tx.projectPayment.update({where:{id:stage.id},data:{
          receivedAmount:bankStoredAmount(received),transactionId,paymentMethod:'bank',updatedAt:now,
          status:paid?'paid':'partial',receivedAt:paid?stage.receivedAt??bt.transactionDate:null,
        }});
        await tx.financialCommand.update({where:{idempotencyKey:receiptKey},data:{
          status:'POSTED',completedAt:now,resultKind:'CLIENT_RECEIPT',resultId:transactionId,
          resultJson:{transactionId,cashDocumentId,creditId,stageId:stage.id,appliedKopecks:applied.toString(),creditKopecks:excess.toString()},
        }});
        await qualifyDesignerBonusInTx(tx as unknown as Prisma.TransactionClient,stage.projectId,actor.id,now);
        await enqueueDesignerBonusReconcile(tx as unknown as Prisma.TransactionClient,{projectId:stage.projectId,actorId:actor.id,eventKey:receiptKey,qualifiedAt:now});
      }

      await tx.transactionMatchingAudit.create({
        data: {
          id: randomUUID(), bankTransactionId, invoiceId: invoice?.id ?? null, confidenceScore: 1,
          method: 'operator_confirmation', decision: 'manual', matchedBy: actor.id,
          notes: stage ? `Этап оплаты ${stage.id};overpaymentKopecks=${bankKopecks(stageOverpayment ?? 0)}` : null,
        },
      });
    }

    await tx.bankTransaction.update({ where: { id: bankTransactionId }, data: { matchingStatus: 'matched', updatedAt: now } });
    await tx.unresolvedTransaction.updateMany({
      where: { bankTransactionId, status: 'open' },
      data: { status: 'resolved', resolvedAt: now, updatedAt: now },
    });
    return { transactionId: transactionId!, replayed: false, projectId: target.projectId,stageOverpayment };
  });
  if (!result.replayed) await processPendingFinanceOutboxAfterCommit();
  return result;
}
