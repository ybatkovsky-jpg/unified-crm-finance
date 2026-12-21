import type { GraphNode } from './process-graph'

export type Participant = {
  userId: string
  role: string
  substituteId?: string
}

export type GraphMember = Participant & { name: string; substituteName?: string }
export type GraphFunction = { id: string; name: string; members: GraphMember[] }

// Resolve the nominal assignment before applying substitutions. A pinned assignment
// must never fall back to another employee who happens to have the same role.
export function graphParticipants<T extends Participant>(node: GraphNode, members: T[], starter?: string) {
  const role = node.recipient ?? 'responsible'
  const recipient = members.find(
    (m) => m.role === role && (!node.recipientUserId || m.userId === node.recipientUserId),
  )
  const assigneeId = recipient?.substituteId ?? recipient?.userId
  const head =
    role === 'head'
      ? undefined
      : members.find(
          (m) =>
            m.role === 'head' &&
            (!node.reviewerUserId || m.userId === node.reviewerUserId) &&
            (m.substituteId ?? m.userId) !== assigneeId,
        )
  const reviewerId =
    role === 'head' ? (starter !== assigneeId ? starter : undefined) : (head?.substituteId ?? head?.userId)
  return { recipient, head, assigneeId, reviewerId }
}
