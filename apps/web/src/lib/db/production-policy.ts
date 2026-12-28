// V1 covers manufacturing. Delivery and installation use the project records.
export const REQUIRED_FACTORY_CODES = [
  'ZAKAZ_MATERIALOV', 'POSTUPLENIE', 'RASKROY',
  'POLIROVKA', 'KONTROL_KACHESTVA', 'UPAKOVKA',
] as const

const template = new Set<string>([...REQUIRED_FACTORY_CODES, 'DOSTAVKA', 'MONTAZH'])
export function templateCode(code: string) { return template.has(code.trim().toUpperCase()) }

type Stage = {code:string; status:string; completedAt?: Date | string | null}
export function incompleteFactoryStages(rows: readonly Stage[]) {
  return REQUIRED_FACTORY_CODES.filter(code => {
    const found = rows.filter(row => row.code === code)
    return found.length !== 1 || found[0].status !== 'completed' || !found[0].completedAt
  })
}

const transitions = {
  planning: ['active'],
  active: ['paused','completed'],
  paused: ['active'],
  completed: [],
  cancelled: [],
} as const
type Status = keyof typeof transitions
export function knownStatus(value: unknown): value is Status {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(transitions,value)
}
export function editable(status:string) {
  return status === 'planning' || status === 'active' || status === 'paused'
}
// A repeated nonterminal status is a metadata PATCH, never a new transition.
// Cancellation requires a separate audited command in the next slice.
export function allowedStatus(from:string,to:unknown) {
  return knownStatus(from) && editable(from) && knownStatus(to) &&
    (from === to || (transitions[from] as readonly string[]).includes(to))
}
