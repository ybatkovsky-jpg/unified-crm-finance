import { LearningCenter } from "@/components/learning/learning-center"

export default async function LearningPage({ searchParams }: {
  searchParams: Promise<{ program?: string }>
}) {
  const { program } = await searchParams
  return <LearningCenter programId={program} />
}
