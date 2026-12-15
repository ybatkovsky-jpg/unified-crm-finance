/**
 * Matching engine — авто-сверка банк-транзакций со счетами/контрагентами (FIN-02).
 *
 * Для исходящих операций ищет поставщика по ИНН и возможный счёт по сумме.
 * Результат поиска записывается как предложение. Операцию проводит пользователь.
 */

import { prisma } from '@/lib/db/prisma';
import type { BankTransaction, Counterparty, Invoice, Prisma } from '@prisma/client';
import { syncInvoiceCashflow } from '@/lib/db/cashflow-realization';
import { lockProjectPayment } from '@/lib/db/project-payments';
import { createHash, randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors';
import { canViewAllProjects } from '@/lib/auth/roles';
import type { SessionUser } from '@/lib/auth/session';

export interface MatchResult {
  bankTransactionId: string;
  matched: boolean;
  confidence: number;
  method: string;
  invoiceId: string | null;
  counterpartyId: string | null;
  matchedBy: string | null;
}

export interface MatchSummary {
  total: number;
  matched: number;
  unmatched: number;
  results: MatchResult[];
}

/** Найти кандидатов для несверенных исходящих операций выписки. */
export async function matchBankTransactions(statementId: string): Promise<MatchSummary> {
  const statement = await prisma.bankStatement.findUnique({ where: { id: statementId } });
  if (!statement) throw new NotFoundError('Bank statement not found');

  const bankTxns = await prisma.bankTransaction.findMany({
    where: { statementId, direction: 'outgoing', matchingStatus: 'unmatched' },
  });

  const results: MatchResult[] = [];
  let matchedCount = 0;

  for (const bt of bankTxns) {
    const result = await matchSingle(bt);
    results.push(result);
    if (result.matched) matchedCount++;
  }

  return {
    total: bankTxns.length,
    matched: matchedCount,
    unmatched: bankTxns.length - matchedCount,
    results,
  };
}

/** Сверить одну банк-транзакцию: найти контрагента по ИНН, счёт по сумме. */
async function matchSingle(bt: BankTransaction): Promise<MatchResult> {
  const now = new Date();
  const amount = Number(bt.amount);

  // 1. Найти контрагента по ИНН.
  let counterparty: Counterparty | null = null;
  if (bt.counterpartyInn) {
    counterparty = await prisma.counterparty.findFirst({
      where: { inn: bt.counterpartyInn },
    });
  }

  // 2. Найти счёт по контрагенту + сумме (если контрагент найден).
  let invoice: Invoice | null = null;
  let confidence = 0;
  let method = '';
  let matchedBy: string | null = null;

  if (counterparty) {
    // Счета этого контрагента-поставщика на близкую сумму.
    invoice = await prisma.invoice.findFirst({
      where: {
        supplierId: counterparty.id, paidAt: null, status: { not: 'cancelled' },
        // допуск ±1% от суммы
        totalAmount: { gte: amount * 0.99, lte: amount * 1.01 },
      },
    });

    if (invoice) {
      confidence = 1.0;
      method = 'inn+amount';
      matchedBy = `ИНН ${bt.counterpartyInn} + сумма`;
    } else {
      // Контрагент найден, но точной суммы нет — средний confidence.
      confidence = 0.7;
      method = 'inn';
      matchedBy = `ИНН ${bt.counterpartyInn}`;
    }
  } else if (amount > 0) {
    // ИНН не найден — попробовать по сумме + назначению (слабое совпадение).
    invoice = await prisma.invoice.findFirst({
      where: {
        paidAt: null, status: { not: 'cancelled' },
        totalAmount: { gte: amount * 0.99, lte: amount * 1.01 },
      },
    });
    if (invoice) {
      confidence = 0.5;
      method = 'amount';
      matchedBy = 'сумма';
    }
  }

  const matched = confidence >= 0.7;

  // Записать аудит.
  await prisma.transactionMatchingAudit.create({
    data: {
      id: randomUUID(),
      bankTransactionId: bt.id,
      invoiceId: invoice?.id ?? null,
      confidenceScore: confidence,
      method,
      decision: matched ? 'auto' : 'manual',
      matchedBy,
      notes: matched ? 'Предложение для подтверждения' : 'Требует ручного разбора',
      createdAt: now,
    },
  });

  // Обновить статус банк-транзакции.
  if (matched) {
    await prisma.bankTransaction.updateMany({
      where: { id: bt.id, matchingStatus: 'unmatched' },
      data: { matchingStatus: 'suggested' },
    });
  } else {
    // В очередь ручного разбора (если ещё не в очереди).
    const existingUnresolved = await prisma.unresolvedTransaction.findFirst({
      where: { bankTransactionId: bt.id },
    });
    if (!existingUnresolved) {
      await prisma.unresolvedTransaction.create({
        data: {
          id: randomUUID(),
          bankTransactionId: bt.id,
          amount: bt.amount,
          reason: 'Низкий confidence сверки',
          status: 'open',
          updatedAt: now,
        },
      });
    }
  }

  return {
    bankTransactionId: bt.id,
    matched,
    confidence,
    method,
    invoiceId: invoice?.id ?? null,
    counterpartyId: counterparty?.id ?? null,
    matchedBy,
  };
}

/** Подтвердить банковскую операцию и её привязку в одной транзакции. */
export async function confirmMatch(
  bankTransactionId: string,
  options: { invoiceId?: string; projectPaymentId?: string },
  actor: SessionUser,
): Promise<{ transactionId: string; replayed: boolean; projectId: string }> {
  return prisma.$transaction(async (tx) => {
    const bt = await tx.bankTransaction.findUnique({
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
    const externalId = account && bt.externalId ? createHash('sha256').update(JSON.stringify([
      account, bt.externalId, bt.direction, bt.transactionDate.toISOString(), String(bt.amount),
      bt.counterpartyAccount || bt.counterpartyInn || bt.counterpartyName,
    ])).digest('hex') : bt.id;
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${externalId}, 0))`;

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

    const existing = await tx.transaction.findFirst({
      where: { source: 'import', externalId: { in: [bt.id, externalId] } },
      select: { id: true, projectId: true, invoiceId: true, paymentType: true, deletedAt: true },
    });
    if (existing && (existing.deletedAt || existing.projectId !== target.projectId ||
      existing.invoiceId !== (invoice?.id ?? null) || existing.paymentType !== (stage?.paymentType ?? null))) {
      throw new ConflictError('Операция уже проведена с другими реквизитами.');
    }

    const now = new Date();
    const amount = Number(bt.amount);
    const kopecks = Math.round(amount * 100);
    if (kopecks <= 0) throw new ValidationError('Сумма операции должна быть положительной.');
    const type = outgoing ? 'expense' : 'income';
    let transactionId = existing?.id;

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
        const { _sum } = await tx.transaction.aggregate({
          where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', deletedAt: null },
          _sum: { amount: true },
        });
        if (locked.paidAt && _sum.amount == null) throw new ConflictError('Счёт уже оплачен.');
        const remainder = Math.round(Number(locked.totalAmount) * 100) - Math.round(Number(_sum.amount ?? 0) * 100);
        if (kopecks > remainder) throw new ConflictError('Сумма операции превышает остаток по счёту.');
        await tx.invoice.update({
          where: { id: invoice.id },
          data: { paidAt: kopecks === remainder ? bt.transactionDate : null },
        });
      }

      const transaction = await tx.transaction.create({
        data: {
          id: randomUUID(), projectId: target.projectId, categoryId: category.id,
          counterpartyId: invoice?.supplierId ?? null, invoiceId: invoice?.id ?? null,
          createdBy: actor.id, date: bt.transactionDate, amount, type, status: 'confirmed',
          description: bt.paymentPurpose ?? bt.counterpartyName ?? 'Импорт банк-выписки',
          source: 'import', externalId, paymentMethod: 'bank', paymentType: stage?.paymentType,
          updatedAt: now,
        },
      });
      transactionId = transaction.id;
      if (invoice) await syncInvoiceCashflow(tx as unknown as Prisma.TransactionClient, invoice.id, transaction.id, actor.id, bt.transactionDate);

      if (stage) {
        const updated = await tx.projectPayment.update({
          where: { id: stage.id },
          data: {
            receivedAmount: { increment: amount }, transactionId, paymentMethod: 'bank', updatedAt: now,
          },
        });
        const paid = Math.round(Number(updated.receivedAmount) * 100) >= Math.round(Number(updated.plannedAmount) * 100);
        await tx.projectPayment.update({
          where: { id: stage.id },
          data: { status: paid ? 'paid' : 'partial', receivedAt: paid ? updated.receivedAt ?? bt.transactionDate : null },
        });
      }

      await tx.transactionMatchingAudit.create({
        data: {
          id: randomUUID(), bankTransactionId, invoiceId: invoice?.id ?? null, confidenceScore: 1,
          method: 'operator_confirmation', decision: 'manual', matchedBy: actor.id,
          notes: stage ? `Этап оплаты ${stage.id}` : null,
        },
      });
    }

    await tx.bankTransaction.update({ where: { id: bankTransactionId }, data: { matchingStatus: 'matched', updatedAt: now } });
    await tx.unresolvedTransaction.updateMany({
      where: { bankTransactionId, status: 'open' },
      data: { status: 'resolved', resolvedAt: now, updatedAt: now },
    });
    return { transactionId: transactionId!, replayed: Boolean(existing), projectId: target.projectId };
  });
}
