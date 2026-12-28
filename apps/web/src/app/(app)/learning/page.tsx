import { LearningCenter } from "@/components/learning/learning-center"
import { notFound } from "next/navigation"
import { learningModuleEnabled } from "@/lib/auth/pilot-scope"

export default async function LearningPage({ searchParams }: {
  searchParams: Promise<{ program?: string }>
}) {
  if (!learningModuleEnabled()) notFound()
  const { program } = await searchParams
  return <LearningCenter programId={program} />
}
