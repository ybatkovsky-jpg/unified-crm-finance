'use client'

import { BaseEdge, MarkerType, type EdgeProps } from '@xyflow/react'
import type { GraphEdge, ProcessGraph } from '@/lib/org/process-graph'

function PollingEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  markerEnd,
  style,
  label,
  selected,
}: EdgeProps) {
  const bottom = Math.max(sourceY, targetY) + 82
  const path = [
    'M',
    sourceX,
    sourceY,
    'Q',
    sourceX + 30,
    sourceY,
    sourceX + 30,
    sourceY + 25,
    'V',
    bottom - 16,
    'q',
    0,
    16,
    -16,
    16,
    'H',
    targetX - 14,
    'q',
    -16,
    0,
    -16,
    -16,
    'V',
    targetY + 25,
    'Q',
    targetX - 30,
    targetY,
    targetX,
    targetY,
  ].join(' ')
  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      style={{ ...style, strokeWidth: selected ? 4 : 2 }}
      label={label}
      labelX={(sourceX + targetX) / 2}
      labelY={bottom}
    />
  )
}

export const processEdgeTypes = { polling: PollingEdge }

export function processEdge(graph: ProcessGraph, edge: GraphEdge) {
  const color = edge.branch === 'no' ? '#bc5542' : edge.branch === 'yes' ? '#278155' : '#95856e'
  return {
    ...edge,
    type:
      edge.branch === 'no' && graph.nodes.some((n) => n.id === edge.source && n.kind === 'result')
        ? 'polling'
        : 'default',
    markerEnd: { type: MarkerType.ArrowClosed, color },
    style: { stroke: color, strokeWidth: 2 },
    label: edge.branch === 'yes' ? 'Да' : edge.branch === 'no' ? 'Нет' : undefined,
  }
}
