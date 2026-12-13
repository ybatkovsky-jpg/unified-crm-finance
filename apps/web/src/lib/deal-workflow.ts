export const dealWorkflowPrefix = 'deal-workflow:'

export const manualDealSteps = new Set(['call', 'meeting', 'present', 'approval', 'technologist', 'materials'])

export function dealTaskStep(id: string) {
  return id.startsWith(dealWorkflowPrefix) ? id.split(':')[2] : undefined
}
