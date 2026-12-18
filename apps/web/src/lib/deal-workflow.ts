/**
 * Автоматические задачи сделки, привязанные к стадиям воронки продаж.
 *
 * Каждая коммерческая стадия воронки имеет одну задачу-шаг. Пока сделка стоит
 * на стадии, открыта задача именно этой стадии. После её выполнения сделка
 * переходит на следующую стадию, и там появляется задача уже нового этапа.
 */

export const dealWorkflowPrefix = 'deal-workflow:'

/** Шаги, которые сотрудник отмечает вручную в карточке сделки. */
export const manualDealSteps = new Set([
  'call',
  'meeting',
  'present',
  'approval',
  'contract',
  'technologist',
  'materials',
])

export interface DealSalesStep {
  /** Код шага в id задачи: deal-workflow:<dealId>:<code> */
  code: string
  /** Код стадии воронки, к которой привязана задача. */
  stageCode: string
  title: string
}

/**
 * Коммерческие шаги воронки. Порядок массива совпадает с порядком стадий
 * по умолчанию: new → qualified → meeting → proposal → negotiation.
 * Стадия «contract» уже не имеет коммерческой задачи: после подготовки
 * договора подключается сценарий подписи/заказа (sign, advance, ...).
 */
export const dealSalesSteps: readonly DealSalesStep[] = [
  { code: 'call', stageCode: 'new', title: 'Позвонить клиенту' },
  { code: 'meeting', stageCode: 'qualified', title: 'Договориться о встрече' },
  { code: 'present', stageCode: 'meeting', title: 'Провести презентацию' },
  { code: 'approval', stageCode: 'proposal', title: 'Получить согласование предложения' },
  { code: 'contract', stageCode: 'negotiation', title: 'Подготовить договор' },
]

export function dealSalesStepForStage(stageCode: string): DealSalesStep | undefined {
  return dealSalesSteps.find((step) => step.stageCode === stageCode)
}

export function isDealSalesStep(step: string | undefined): boolean {
  return !!step && dealSalesSteps.some((item) => item.code === step)
}

export function dealTaskStep(id: string) {
  return id.startsWith(dealWorkflowPrefix) ? id.split(':')[2] : undefined
}

export interface DealWorkflowStage {
  id: string
  order: number
  isLostStage?: boolean | null
}

/**
 * Следующая стадия воронки после текущей (по порядку order).
 * Проигрышные стадии пропускаем — они не являются «следующим этапом».
 */
export function nextDealStage<T extends DealWorkflowStage>(stages: T[], currentStageId: string): T | undefined {
  const current = stages.find((stage) => stage.id === currentStageId)
  if (!current) return undefined
  return stages
    .filter((stage) => stage.order > current.order && !stage.isLostStage)
    .sort((a, b) => a.order - b.order)[0]
}
