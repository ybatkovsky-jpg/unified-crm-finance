import { DutiesPanel } from '@/components/org/duties-panel'

export default async function DutiesPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const { edit } = await searchParams
  return <DutiesPanel key={edit ?? 'personal'} edit={edit} />
}
