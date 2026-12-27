# SEC01-D — bank receipt and client refund private RPCs, 2026-12-27

Latest product SHA `882b159a7e05a3693f43354011be6d190b982d60` on GitHub `wip/fin-sec01-broker`.

- `4f726ef2`: migrations 121/122 and shared receipt effects. SQL bank identity parity 11 rows/121 overlap comparisons, including weak evidence, modified amount, Russian text and max decimal. Private bank receipt under guard role through commit: real stage update, overpayment credit, matching audit, unresolved queue, repeat with fresh grant, consumed JTI rejection, changed amount/stage and duplicate rejection. Full Vitest and tsc green. [CI 52042508141](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52042508141) SUCCESS.
- `882b159a`: migrations 123/124 and refund RPC. Existing refund binding/request hash parity 11 approvals, 10 posted commands, versions 1 and 2. Live guard execution v1 credit, v2 mixed release+credit refund+direct refund, direct-only, stale recipient failure with no command, fresh-grant replay, consumed JTI refusal. Typed refund application and negative delta; existing public refund constraints also run. Fresh empty migrations 124 and upgrade from 116 with real DB broker smoke PASS; final signed-refund header added and rerun PASS on clone. `tsc --noEmit` clean, full Vitest 1763 passed, 10 skipped. [CI 52043696022](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52043696022) completed SUCCESS (smoke green). Earlier 52043600750 is a redundant run at previous SHA after transient GitHub connection issue.

## Open gates

These are private tested posting functions, unavailable to runtime. Next steps: web adapters and protected session issuer/broker integration under real isolated deployment roles; atomic all-writer cutover and per-stage historical boundary; tighten effective runtime grants and ensure every positive/negative delta and document is protected after boundary; full security T01–T26, CI and integration regression. No independent review/production acceptance. Final merge of all unique relevant branch history into main remains authorized after the complete plan and successful integrated regression; production deploy separate.

