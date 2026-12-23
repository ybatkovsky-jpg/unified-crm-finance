import { describe, it, expect } from 'vitest'
import {
  evaluateAcceptanceCoverage
} from '@/lib/finance/acceptance-coverage'

const signedAt = new Date('2026-12-23T00:00:00Z')

function fixture() {
  return {
    contractKopecks: 50000000n,
    financialMode: true,

    acts: [
      { id: 'a1', status: 'signed', signedAt },
      { id: 'a2', status: 'signed', signedAt }
    ],

    obligations: [
      { id: 'o1', amountKopecks: 50000000n }
    ],

    allocations: [
      {
        id: 'al1',
        acceptanceActId: 'a1',
        obligationId: 'o1',
        amountKopecks: 20000000n,
        recognizedKopecks: 20000000n
      },
      {
        id: 'al2',
        acceptanceActId: 'a2',
        obligationId: 'o1',
        amountKopecks: 30000000n,
        recognizedKopecks: 30000000n
      }
    ]
  }
}

describe('Acceptance coverage', () => {
  it('accepts complete recognition', () => {
    expect(
      evaluateAcceptanceCoverage(fixture())
    ).toBe(true)
  })

  it('rejects partial recognition', () => {
    const f = fixture()
    f.allocations[1].recognizedKopecks = 10000000n
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects reversed recognition', () => {
    const f = fixture()
    f.allocations[1].recognizedKopecks = 0n
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects excess recognition', () => {
    const f = fixture()
    f.allocations[1].recognizedKopecks = 40000000n
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects draft act', () => {
    const f = fixture()
    f.acts[1].status = 'draft'
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects missing allocation', () => {
    const f = fixture()
    f.allocations.pop()
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects foreign obligation', () => {
    const f = fixture()
    f.allocations[1].obligationId = 'foreign'
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('rejects contract mismatch', () => {
    const f = fixture()
    f.contractKopecks += 1n
    expect(evaluateAcceptanceCoverage(f)).toBe(false)
  })

  it('preserves legacy single signed act', () => {
    const f = fixture()
    expect(evaluateAcceptanceCoverage({
      ...f,
      financialMode: false,
      acts: [f.acts[0]],
      obligations: [],
      allocations: []
    })).toBe(true)
  })

  it('rejects multiple unallocated legacy acts', () => {
    const f = fixture()
    expect(evaluateAcceptanceCoverage({
      ...f,
      financialMode: false,
      obligations: [],
      allocations: []
    })).toBe(false)
  })
})
