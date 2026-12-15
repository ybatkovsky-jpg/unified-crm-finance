/**
 * Bank statement parser (FIN-02).
 *
 * Поддерживает два формата:
 *  1. 1C Client-Bank exchange (текстовый, секции `1CClientBankExchange`,
 *     `СекцияРасчСчет`, `СекцияДокумент`) — стандартный формат выгрузки
 *     из 1С (Озон/Тинькофф и др. банки выгружают в нём или в близком).
 *  2. Толерантный plain-text fallback: парсит строки вида `ключ=значение`
 *     или табличные выгрузки, извлекая дату/сумму/ИНН/назначение эвристически.
 *
 * Допущения (без реального образца файла от заказчика):
 *  — суммы могут содержать пробелы/неразрывные пробелы как разделители тысяч;
 *  — дата в формате DD.MM.YYYY (российский стандарт) или ISO;
 *  — направление платежа: положительная сумма = приход (incoming),
 *    отрицательная = расход; если явного знака нет — считается приходом.
 * При получении реального образца выписки формат уточняется.
 */

import { bankStoredAmount, parseBankKopecks, bankKopecks } from './bank-money';
import { ValidationError } from '@/lib/db/errors';

export type BankDirection = 'incoming' | 'outgoing';

export interface ParsedBankTransaction {
  date: Date;
  amount: number;
  direction: BankDirection;
  counterpartyName: string | null;
  counterpartyInn: string | null;
  counterpartyAccount: string | null;
  paymentPurpose: string | null;
  documentNumber: string | null;
}

export interface ParsedStatement {
  statementDate: Date | null;
  accountNumber: string | null;
  periodFrom: Date | null;
  periodTo: Date | null;
  totalIncome: number;
  totalExpense: number;
  transactions: ParsedBankTransaction[];
}

/** Нормализовать строку числа ("1 234,56" / "1234.56" / "1 234.56") → number. */
function parseAmount(raw: string | null | undefined): bigint {
  if (!raw) throw new ValidationError('В банковском документе отсутствует сумма.')
  return parseBankKopecks(raw)
}
function statementTotals(transactions: ParsedBankTransaction[]) {
  let income=0n, expense=0n
  for (const t of transactions) {
    if(t.direction==='incoming') income+=bankKopecks(t.amount)
    else expense+=bankKopecks(t.amount)
  }
  return {totalIncome:bankStoredAmount(income),totalExpense:bankStoredAmount(expense)}
}

/** Парсить дату DD.MM.YYYY или YYYY-MM-DD. */
function parseDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const s = raw.trim();
  // DD.MM.YYYY
  const m1 = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m1) {
    const d = new Date(Number(m1[3]), Number(m1[2]) - 1, Number(m1[1]));
    return isNaN(d.getTime()) ? null : d;
  }
  // ISO YYYY-MM-DD
  const m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m2) {
    const d = new Date(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}

/** Извлечь числовой ИНН (10 или 12 цифр) из произвольной строки. */
function extractInn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/\b(\d{10}|\d{12})\b/);
  return m ? m[1] : null;
}

type FieldMap = Record<string, string | undefined>;

/** Разобрать секцию документа в поля ключ=значение. */
function parseFields(block: string): FieldMap {
  const fields: FieldMap = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim();
      if (key) fields[key] = value || undefined;
    }
  }
  return fields;
}

/**
 * Декодировать содержимое файла выписки с учётом кодировки 1C.
 *
 * Стандарт 1CClientBankExchange объявляет кодировку в заголовке
 * `Кодировка=Windows` (CP1251). Пробуем строгий UTF-8; при ошибке
 * декодирования откатываемся на Windows-1251.
 */
export function decodeStatementBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

/**
 * Распарсить выписку из сырых байтов файла (FIN-02).
 * Декодирует кодировку и делегирует в parseStatement.
 */
export function parseStatementBytes(bytes: Uint8Array): ParsedStatement {
  return parseStatement(decodeStatementBytes(bytes));
}

/**
 * Основной парсер. Определяет формат и делегирует.
 */
export function parseStatement(content: string): ParsedStatement {
  const text = content.replace(/^\uFEFF/, ''); // убрать BOM
  // 1C Client-Bank: есть заголовок 1CClientBankExchange
  if (/1CClientBankExchange/i.test(text) || /СекцияДокумент/i.test(text)) {
    return parse1CFormat(text);
  }
  // Fallback: эвристический plain-text
  return parsePlainText(text);
}

/** Парсер формата 1C Client-Bank. */
function parse1CFormat(text: string): ParsedStatement {
  let accountNumber: string | null = null;
  let periodFrom: Date | null = null;
  let periodTo: Date | null = null;
  let statementDate: Date | null = null;

  // Секция расчётного счёта — реквизиты выписки
  const accountMatch = text.match(/СекцияРасчСчет([\s\S]*?)(?:КонецРасчСчет|$)/);
  if (accountMatch) {
    const f = parseFields(accountMatch[1]);
    accountNumber = f['РасчСчет'] ?? f['РасчетныйСчет'] ?? f['Счет'] ?? null;
    periodFrom = parseDate(f['ДатаНачала']);
    periodTo = parseDate(f['ДатаКонца']);
  }
  statementDate = periodTo;

  // Секции документов — отдельные платежи.
  // Формат 1C: строка `СекцияДокумент=<ТипДокумента>` открывает блок, далее поля,
  // блок заканчивается `КонецДокумента`.
  const transactions: ParsedBankTransaction[] = [];
  const docRegex = /СекцияДокумент(?:=([^\r\n]*))?([\s\S]*?)(?=СекцияДокумент|КонецФайла|$)/g;
  let docMatch: RegExpExecArray | null;
  while ((docMatch = docRegex.exec(text)) !== null) {
    const docTypeHeader = (docMatch[1] || '').trim();
    const f = parseFields(docMatch[2]);
    const amount = parseAmount(f['Сумма']);
    if (amount === 0n) continue;

    // В 1C направление определяется по счёту контрагента относительно нашего
    // расчётного счёта выписки: мы плательщик → списание (outgoing),
    // мы получатель → поступление (incoming).
    const docType = (docTypeHeader || f['ВидДокумента'] || '').toLowerCase().replace(/\s+/g, '');
    const payerAccount = (f['ПлательщикСчет'] ?? f['ПлательщикРасчСчет'] ?? '').replace(/\D/g, '');
    const receiverAccount = (f['ПолучательСчет'] ?? f['ПолучательРасчСчет'] ?? '').replace(/\D/g, '');
    const ourAccount = (accountNumber ?? '').replace(/\D/g, '');

    let isOutgoing: boolean;
    if (ourAccount && payerAccount && payerAccount === ourAccount) {
      isOutgoing = true;
    } else if (ourAccount && receiverAccount && receiverAccount === ourAccount) {
      isOutgoing = false;
    } else {
      // Фолбэк: тип документа / знак суммы.
      isOutgoing =
        docType.includes('списание') ||
        docType.includes('платежноепоручение') ||
        docType.includes('расход') ||
        amount < 0n;
    }
    const direction: BankDirection = isOutgoing ? 'outgoing' : 'incoming';
    const absAmount = bankStoredAmount(amount < 0n ? -amount : amount);

    transactions.push({
      date: parseDate(f['Дата'] ?? f['ДатаПроведения']) ?? statementDate ?? (()=>{throw new ValidationError('Не указана дата банковской операции.')})(),
      amount: absAmount,
      direction,
      counterpartyName: isOutgoing
        ? f['Получатель'] ?? f['НаименованиеПолучателя'] ?? null
        : f['Плательщик'] ?? f['НаименованиеПлательщика'] ?? null,
      counterpartyInn: extractInn(isOutgoing
        ? f['ПолучательИНН'] ?? f['ИНН'] ?? f['Получатель1'] ?? null
        : f['ПлательщикИНН'] ?? f['ИНН'] ?? f['Плательщик1'] ?? null),
      counterpartyAccount: (isOutgoing ? receiverAccount : payerAccount) || null,
      paymentPurpose: f['НазначениеПлатежа'] ?? f['Назначение'] ?? null,
      documentNumber: f['Номер'] ?? f['НомерДокумента'] ?? null,
    });
  }

  const { totalIncome,totalExpense } = statementTotals(transactions);

  return {
    statementDate,
    accountNumber,
    periodFrom,
    periodTo,
    totalIncome,
    totalExpense,
    transactions,
  };
}

/**
 * Эвристический plain-text парсер (для не-1C выгрузок).
 * Поддерживает строки вида `ключ=значение` и табличные строки (разделённые табом/точкой с запятой).
 * Поля распознаются по подстрокам в ключах/заголовках.
 */
function parsePlainText(text: string): ParsedStatement {
  const transactions: ParsedBankTransaction[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Строка ключ=значение
    if (line.includes('=')) {
      const f = parseFields(line);
      if (!f['Сумма'] && !f['Amount']) continue;
      const amount = parseAmount(f['Сумма'] ?? f['Amount']);
      if (amount === 0n) continue;
      const date = parseDate(f['Дата'] ?? f['Date'] ?? f['Дата операции']);
      transactions.push({
        date: date ?? (()=>{throw new ValidationError('Не указана дата банковской операции.')})(),
        amount: bankStoredAmount(amount < 0n ? -amount : amount),
        direction: amount < 0n ? 'outgoing' : 'incoming',
        counterpartyName: f['Плательщик'] ?? f['Наименование'] ?? f['Контрагент'] ?? null,
        counterpartyInn: extractInn(f['ИНН'] ?? f['Inn'] ?? null),
        counterpartyAccount: f['Счет'] ?? f['РасчСчет'] ?? null,
        paymentPurpose: f['Назначение'] ?? f['НазначениеПлатежа'] ?? f['Purpose'] ?? null,
        documentNumber: f['Номер'] ?? f['Number'] ?? null,
      });
      continue;
    }
    // Табличная строка: дата;контрагент;назначение;сумма
    const cols = line.split(/[\t;]/).map((c) => c.trim());
    if (cols.length >= 4) {
      const date = parseDate(cols[0]);
      if (!date) continue;
      const amount = parseAmount(cols[cols.length - 1]);
      if (amount !== 0n) {
        transactions.push({
          date,
          amount: bankStoredAmount(amount < 0n ? -amount : amount),
          direction: amount < 0n ? 'outgoing' : 'incoming',
          counterpartyName: cols[1] || null,
          counterpartyInn: extractInn(cols[1]),
          counterpartyAccount: null,
          paymentPurpose: cols[2] || null,
          documentNumber: null,
        });
      }
    }
  }

  const { totalIncome,totalExpense } = statementTotals(transactions);

  return {
    statementDate: new Date(),
    accountNumber: null,
    periodFrom: null,
    periodTo: null,
    totalIncome,
    totalExpense,
    transactions,
  };
}
