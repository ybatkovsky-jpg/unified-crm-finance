export type RunEvent = {
  action: string
  at: string
  coveredUserId?: string
  coveredReviewerId?: string
  nodeId?: string
  choice?: string
  taskId?: string | null
  reason?: string
  index?: number
  checked?: boolean
}

type WorkHistory = { nodeId: string; taskId: string | null; journal: RunEvent[] }

export function runHistory(run: { journal: RunEvent[]; work: WorkHistory[] }) {
  const actions = run.work.flatMap((work) =>
    work.journal
      .filter((e) => ['submit', 'approve', 'return', 'overdue', 'checkItem'].includes(e.action))
      .map((e) => ({
        ...e,
        nodeId: work.nodeId,
        taskId: work.taskId,
        reason: e.action === 'return' ? e.reason : undefined,
      })),
  )
  return [...run.journal, ...actions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

export function lastReturn(work: WorkHistory) {
  return work.journal
    .slice()
    .reverse()
    .find((e) => e.action === 'return')?.reason
}
