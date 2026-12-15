/**
 * BankStatementRepository — импорт и хранение банк-выписок (FIN-02).
 *
 * Модели BankStatement / BankTransaction / TransactionMatchingAudit /
 * UnresolvedTransaction уже мигрированы. Здесь — прикладной слой:
 * импорт распарсенной выписки, выборки, удаление.
 */

import { prisma } from './prisma';
import type { BankStatement, BankTransaction, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from './errors';
import { bankKopecks,bankStoredAmount } from '@/lib/finance/bank-money';
import { bankOverlapIndex, sameIdentifiedStatement, parsedIdentity } from '@/lib/finance/bank-identity';
import type { ParsedStatement } from '@/lib/finance/statement-parser';

export type BankStatementWithTx = Prisma.BankStatementGetPayload<{
  include: { BankTransaction: true; FileEntity: true };
}>;

export class BankStatementRepository {
  /**
   * Импортировать распарсенную выписку: создать BankStatement + BankTransaction[].
   * sourceFileId — ссылка на загруженный файл (FileEntity).
   */
  async importStatement(sourceFileId: string | null, parsed: ParsedStatement, id: string = randomUUID()): Promise<BankStatement> {
    const now = new Date();
    const data: Prisma.BankStatementUncheckedCreateInput = {
        id,
        accountNumber: parsed.accountNumber,
        statementDate: parsed.statementDate ?? now,
        periodFrom: parsed.periodFrom,
        periodTo: parsed.periodTo,
        currency: 'RUB',
        totalIncome: parsed.totalIncome,
        totalExpense: parsed.totalExpense,
        sourceFileId,
        status: 'parsed',
        parsedAt: now,
        updatedAt: now,
        BankTransaction: { create: parsed.transactions.map((t) => ({
          id: randomUUID(),
          transactionDate: t.date,
          amount: t.amount,
          direction: t.direction,
          counterpartyName: t.counterpartyName,
          counterpartyInn: t.counterpartyInn,
          counterpartyAccount: t.counterpartyAccount,
          description: null,
          paymentPurpose: t.paymentPurpose,
          matchingStatus: 'unmatched',
          externalId: t.documentNumber ?? null,
          updatedAt: now,
        })) },
    };
    return prisma.$transaction(async tx => {
      // Serialize imports even when byte hashes differ; no schema migration.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('bank-statement-import-e02-04', 0))`;
      const exact=await tx.bankStatement.findUnique({where:{id}});
      if(exact)return exact;
      const rows=parsed.transactions.map(parsedIdentity);
      const dates=rows.map(r=>r.transactionDate);
      const dateFrom=dates.reduce((a,b)=>a<b?a:b),dateTo=dates.reduce((a,b)=>a>b?a:b);
      const candidates=await tx.bankStatement.findMany({
        where:{BankTransaction:{some:{transactionDate:{gte:dateFrom,lte:dateTo}}}},
        include:{BankTransaction:true},orderBy:{id:'asc'},
      });
      // Return existing statement for reordered identified documents; reject partial
      // overlap or ambiguous weak evidence rather than drop rows or invent identity.
      const identical=candidates.filter(other=>sameIdentifiedStatement(parsed.accountNumber,rows,other.accountNumber,other.BankTransaction));
      if(identical.length===1)return identical[0];
      if(identical.length>1)throw new ConflictError('Найдено несколько исторических копий выписки. Требуется ручная сверка.');
      const index=bankOverlapIndex(candidates.flatMap(other=>other.BankTransaction.map(row=>({account:other.accountNumber,row}))));
      if(rows.some(row=>index.has(parsed.accountNumber,row)))
        throw new ConflictError('Выписка содержит ранее импортированные или неоднозначно совпадающие операции. Требуется ручная сверка; файл не изменён.');
      const within=bankOverlapIndex([]);
      for(const row of rows){
        if(within.has(parsed.accountNumber,row))throw new ConflictError('В файле есть повторяющиеся или неразличимые операции. Требуется ручная сверка.');
        within.add(parsed.accountNumber,row);
      }
      const income=rows.filter(r=>r.direction==='incoming').reduce((a,r)=>a+bankKopecks(r.amount),0n);
      const expense=rows.filter(r=>r.direction==='outgoing').reduce((a,r)=>a+bankKopecks(r.amount),0n);
      data.totalIncome=bankStoredAmount(income);data.totalExpense=bankStoredAmount(expense);
      return tx.bankStatement.create({data});
    });
  }

  async findById(id: string): Promise<BankStatementWithTx | null> {
    return prisma.bankStatement.findUnique({
      where: { id },
      include: {
        BankTransaction: { orderBy: { transactionDate: 'asc' } },
        FileEntity: true,
      },
    });
  }

  async list(): Promise<BankStatement[]> {
    return prisma.bankStatement.findMany({
      orderBy: { statementDate: 'desc' },
      include: { _count: { select: { BankTransaction: true } } },
    });
  }

  async findBankTransactions(statementId: string): Promise<BankTransaction[]> {
    return prisma.bankTransaction.findMany({
      where: { statementId },
      orderBy: { transactionDate: 'asc' },
    });
  }

  async delete(id: string): Promise<BankStatement> {
    return prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "BankStatement" WHERE "id" = ${id} FOR UPDATE
      `;
      if (!locked.length) throw new NotFoundError('Выписка не найдена.');
      if (await tx.bankTransaction.findFirst({ where: { statementId: id }, select: { id: true } })) {
        throw new ConflictError('Нельзя удалить выписку с банковскими операциями. Сохраните историю сверки.');
      }
      return tx.bankStatement.delete({ where: { id } });
    });
  }
}

export const bankStatements = new BankStatementRepository();
export default bankStatements;
