import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('deal detail commercial offers integration', () => {
  it('mounts the offers section exactly once before the activity feed', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/app/(app)/deals/[id]/page.tsx'), 'utf8')
    expect(source).toMatch(/import\s*\{\s*DealOffersSection\s*\}\s*from\s*["']@\/components\/deals\/deal-offers-section["']/)
    const mounts = [...source.matchAll(/<DealOffersSection\b[^>]*\/>/g)]
    expect(mounts).toHaveLength(1)
    expect(mounts[0][0]).toMatch(/dealId=\{deal\.id\}/)
    const activity = source.indexOf('Лента активности: история стадий')
    expect(activity).toBeGreaterThan(-1)
    expect(mounts[0].index).toBeLessThan(activity)
  })
})
