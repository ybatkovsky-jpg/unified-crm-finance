/**
 * Общие форматтеры для отчётных страниц учёта/аналитики.
 * Единый ru-RU/RUB вместо локальных копий в каждой странице.
 */

const currencyFmt = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  maximumFractionDigits: 0,
})

/** Сумма в рублях без копеек: 1234567 → «1 234 567 ₽». */
export function formatCurrency(amount: number): string {
  return currencyFmt.format(amount)
}

/** Подписанная сумма для доходов/расходов: +1 234 ₽ / −1 234 ₽. */
export function formatSigned(amount: number, positive: boolean): string {
  const sign = positive ? "+" : "−"
  return `${sign}${currencyFmt.format(Math.abs(amount))}`
}

/** Метка месяца "2026-01" → «янв 2026». */
const MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]
export function formatMonthLabel(month: string): string {
  const [y, m] = month.split("-")
  const idx = parseInt(m, 10) - 1
  if (idx < 0 || idx > 11) return month
  return `${MONTHS_SHORT[idx]} ${y}`
}

const projectPaymentDescriptions = new Map([
  ["prepayment", "Предоплата клиента"],
  ["final", "Финальная оплата клиента"],
  ["other", "Прочая оплата клиента"],
])

export function projectPaymentDescription(paymentType: string): string {
  return projectPaymentDescriptions.get(paymentType) ?? "Оплата клиента"
}

export function formatTransactionDescription(description: string | null): string | null {
  const legacyType = description?.match(/^Оплата клиента \((prepayment|final|other)\)$/)?.[1]
  return legacyType ? projectPaymentDescription(legacyType) : description
}

export const ORDER_STATUS_LABELS: Record<string, string> = {
  lead: "Подготовка",
  active: "В работе",
  paused: "На паузе",
  completed: "Закрыт",
}
