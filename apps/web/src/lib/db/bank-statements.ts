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
    try {
      return await prisma.bankStatement.create({ data });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
        const existing = await prisma.bankStatement.findUnique({ where: { id } });
        if (existing) return existing;
      }
      throw error;
    }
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
