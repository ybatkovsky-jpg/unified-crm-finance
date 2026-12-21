import type { GraphNode } from '@/lib/org/process-graph'
import { graphParticipants, type GraphMember } from '@/lib/org/graph-participants'

function name(m?: GraphMember) {
  return m?.substituteName ? m.name + ' → ' + m.substituteName : (m?.name ?? 'Не назначен')
}

export function GraphPeople({
  node,
  members,
  edit,
}: {
  node: GraphNode
  members: GraphMember[]
  edit: (fields: Partial<GraphNode>) => void
}) {
  const role = node.recipient ?? 'responsible'
  const { recipient, head } = graphParticipants(node, members)
  const missing = !recipient || (role !== 'head' && !head)
  const person = (label: string, field: 'recipientUserId' | 'reviewerUserId', choices: GraphMember[]) => (
    <label>
      {label}
      <select value={node[field] ?? ''} onChange={(e) => edit({ [field]: e.target.value || undefined })}>
        <option value="">Автоматически по роли</option>
        {node[field] && !choices.some((m) => m.userId === node[field]) && (
          <option disabled value={node[field]}>
            Сотрудник недоступен
          </option>
        )}
        {choices.map((m) => (
          <option key={m.userId} value={m.userId}>
            {name(m)}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <fieldset className="grid w-full gap-3 rounded-lg border p-3 md:grid-cols-2">
      <legend className="px-1 text-sm font-medium">Назначение поручения</legend>
      {person(
        'Кому поручить',
        'recipientUserId',
        members.filter((m) => m.role === role),
      )}
      {role === 'head' ? (
        <p className="self-end pb-2 text-sm">Согласует инициатор запуска</p>
      ) : (
        person(
          'Кто согласует',
          'reviewerUserId',
          members.filter((m) => m.role === 'head'),
        )
      )}
      <p className="text-sm md:col-span-2" role="status">
        Сегодня получит {name(recipient)} · Согласует {role === 'head' ? 'инициатор запуска' : name(head)}.{' '}
        При запуске шага учитываются замещения на этот день.
      </p>
      {missing && (
        <p className="text-sm text-destructive md:col-span-2" role="alert">
          Для этого шага нужны разные исполнитель и согласующий. Проверьте назначения и замещения в структуре.
        </p>
      )}
    </fieldset>
  )
}
