# FIN-B.5.1 — audit of `releaseWipForSignedAct` and gap-closure proposal

Status: **FIN-B.5.1 audit only — proposal for Vera approval before B5.2.**
Baseline product: `8ee594e24806a0d0c9d14b86549a198bc5f23fb3`.
Harness baseline: `5d4c6666bab472dd67bb19d5b2ca07e6bcd044d1`.
No product code changes in this slice. Line references are to the baseline product tree.

## 1. What already exists

| Mechanism | Factual behaviour at baseline | Decision |
|---|---|---|
| Sign transaction orchestration | `apps/web/src/lib/db/acceptance-act.ts:145-163` takes `lockFinancialWriter` → Project/Act row locks, updates `draft`→`signed`, posts revenue originals, then calls `releaseWipForSignedAct`, then designer-bonus hooks. All are in one transaction. | Reuse; do not rewrite. |
| Release of pre-act WIP | `finance-cost.ts:263-341` reads ORIGINAL revenue rows for the act/project, gathers ORIGINAL non-`DESIGNER_BONUS` CostEvents allocated to those allocation IDs, nets WIP recognitions per event, and for positive net creates linked `WIP −amount` + `COGS +amount` rows carrying `revenueRecognitionId`. | Reuse core algorithm. |
| Idempotency / one-time release | `wip-release:${actId}` FinancialCommand is checked before write; existing POSTED command returns stored recognition IDs. Act lock rejects signing an already signed act. | Reuse; test public repeat-sign and direct replay semantics. |
| B4 draft allocation | `workshop-wip-outflow.ts:265-289` selects WIP only when allocation's act is `draft`; creates ORIGINAL `MATERIAL_CONSUMPTION`/`SCRAP`/`WORKSHOP_WRITE_OFF` CostEvent + WIP recognition with allocationId. | Reuse; no B5.2 edit to B4 movement/lot code required for base path. |
| B4 signed allocation | Same block sets `location='COGS'` for an already signed act, so later consumption is direct COGS and has no WIP to release. | Reuse. |
| B4 without allocation | `allocationId` is null; WIP recognition with null allocation is not selected by release's allocationIds. It is never auto-assigned. | Reuse; enforce with explicit test. |
| Revenue posting | `finance-recognition.ts:280-343` posts one ORIGINAL revenue per allocation inside the sign transaction. No allocations = legacy sign without revenue/release rows. | Reuse. |
| Cost reversal before release | `finance-cost.ts:165-254`: reverseCostEvent rejects reversing a cost while unreversed WIP release rows exist; original pre-act WIP can be reversed before sign (net WIP becomes zero, nothing to release). | Reuse; add B4-material coverage. |
| Revenue reversal / correction | `finance-recognition.ts:193-272`: reversal posts negative revenue and reverses exactly release rows linked to that revenue, restoring WIP while retaining history. After that, reversing the original cost is allowed (`COST-09`). | Reuse existing correction path; approve or reject re-release policy below before changing anything. |
| Designer bonus | `designer-bonus.ts:83-84` posts earned bonus directly at COGS; release excludes `DESIGNER_BONUS`; FIN-A BONUS tests cover earn/pay/no duplicate and revenue reversal retention. | Keep separate; do not route through material release. |
| Result projection | `finance-result.ts:6-25` / `project-financial-result.ts` sums all revenue rows, COGS rows and WIP rows separately. | Reuse; control example is an acceptance test, not a new projection. |

## 2. Existing evidence already re-usable (do not duplicate)

| Existing check | Coverage relevant to B5 |
|---|---|
| `fin-r01-cost-recognition-db-verify.ts` COST-03 | Pre-act MATERIALS WIP → sign creates WIP release −9,000,000 and COGS +9,000,000 linked to revenue; later cost on signed act is direct COGS; ledger projection equals DB result. |
| COST-06…09 | Direct COGS reversal, rejection of reversing released cost, revenue reversal restores WIP and reverses release rows with history, then full cost reversal unwinds to zero. |
| FIN-B.4 `fin-b3-wip-db-verify.ts` WCR-02 | Signed-act B4 consumption goes directly to COGS. |
| FIN-B.4 WCR-12 / WCR-36 | Draft-act B4 consumption posts financial WIP; signing releases WIP→COGS exactly once. |
| FIN-B.4 FINAL-T03 | Both actual concurrency orders: consume-first yields WIP original + release rows (3 recognitions); sign-first yields one direct COGS row; both end COGS 10,000/WIP 0, no double. |
| FIN-B.4 WCR-31 | Manual `recordCost` for automatic material sources rejected, preventing a parallel manual material-cost bypass. |
| FIN-A designer-bonus suite | Auto earn at sign, direct COGS, payment settlement not a second expense, revenue reversal does not auto-reverse earned bonus, generic reversal rejected. |

These cover the main B4→sign path. They do **not** by themselves prove every B5 acceptance boundary below.

## 3. Factual gap matrix

Legend: **NO CODE EXPECTED** = add scenario evidence only; **DECISION** = policy needed before B5.2 code; **HARDEN** = small code change only if test-first confirms the gap.

| Gap ID | Fact observed in baseline | Risk / missing proof | Minimal action proposed |
|---|---|---|---|
| B5-G01 | Release sums all WIP rows for each ORIGINAL allocated event, including B4 multi-slice events; no existing test combines B4 multi-slice FIFO consumption with act signing. | Could miss one slice, release twice, or release wrong allocation. | **NO CODE EXPECTED.** Real-PG: two material slices allocated to same draft act → sign releases each event net WIP once; COGS=sum; WIP=0; command/result links set. |
| B5-G02 | Release only iterates allocationIds from revenue originals; unallocated events have null allocationId. No explicit B5 test asserts they remain WIP after another act on same project signs. | Accidental auto-distribution would violate approved policy. | **NO CODE EXPECTED.** Test allocated + unallocated WIP on one project: sign allocation act → only allocated amount moves to COGS; unallocated WIP unchanged. |
| B5-G03 | Release loops revenue originals, so multiple allocations on one act are structurally handled; existing COST-03 covers single allocation only. | Per-allocation cross-talk or duplicate COGS. | **NO CODE EXPECTED.** Two allocations with different costs: sign releases each own WIP only; totals and per-allocation rows correct. |
| B5-G04 | B4 uses costClass `SCRAP`/`WRITE_OFF` with same WIP/COGS location rule; release excludes only `DESIGNER_BONUS`. No B5 sign release test for allocated scrap/write-off. | Unknown whether all approved cost classes release; possible omission or undesired release. | **DECISION + TEST.** Confirm policy that allocated scrap/write-off is cost of the act like materials. If yes, existing code likely works; add tests only. |
| B5-G05 | Repeat `sign()` reaches act lock and returns conflict while draft→signed already done; `releaseWipForSignedAct` also has a private command replay branch. No explicit real-PG test asserts second sign leaves revenue/release/cost counts unchanged for B4 material costs. | UI/HTTP retry might double release if state check regressed. | **NO CODE EXPECTED.** Same act sign twice (same and different actor) → conflict, no new recognition/COGS/WIP movement; counts/sums unchanged. Test release helper replay only if it is a supported entry point. |
| B5-G06 | Closed-period guards exist in DB (generic `PeriodClose` triggers) and `financeError` maps `CRM_PERIOD_CLOSED`→conflict; sign uses `now`. No B5 test specifically closes current period then signs a draft act with B4 WIP. | Need prove revenue, release, status and command roll back together; confirm domain error not 500. | **TEST FIRST; HARDEN ONLY IF NEEDED.** Closed period → sign fails, act remains draft, no revenue/release/COGS and no POSTED command; reopen → sign succeeds once. If generic trigger already does this atomically, no product change. |
| B5-G07 | Revenue reversal reverses release rows and restores WIP (COST-08). The signed act cannot be re-signed and `wip-release:${actId}` is already POSTED; no existing mechanism re-releases that restored WIP without full cost reversal/new business event. | Ambiguous correction policy for credit/returned act: restored WIP could remain stranded if business expects a replacement act to recognize it again. | **DECISION before B5.2.** Recommended minimal B5 scope: preserve current behavior; reversal returns cost to WIP, repeat sign forbidden; a later approved correction/re-release belongs to FIN-D/new act policy. Document limitation; do not invent automatic redistribution/release. If Vera requires re-release now, design explicit release generation/credit linkage and tests as separate change. |
| B5-G08 | Release excludes `DESIGNER_BONUS`; bonus earn already posts COGS directly. Control example includes 25,000 bonus. | A broad release rewrite could double-count bonus or materialize it in WIP. | **NO CODE EXPECTED.** End-to-end control example test: materials180000 + delivery10000 + installation25000 + designer bonus25000 → cost240000, revenue500000, gross260000, margin52%; WIP0 after all conditions; payment does not add COGS. |
| B5-G09 | Release nets WIP for ORIGINAL events; CostRecognition reversals keep original costEventId, and R01 COST-08/09 prove post-release reversal. No test of partial/no-cost/multi-slice pre-sign reversal then sign. | Netting negative/zero WIP or releasing stale gross amount. | **NO CODE EXPECTED.** B4 material: partial reversal before sign → sign releases only remaining positive net; fully reversed/zero cost → no release rows/COGS and no bogus command. |
| B5-G10 | Existing `wip-release` command replay check validates type/actor/project/status but not stored requestHash, and returns saved result IDs without re-reading rows. Public `sign` blocks signed act before helper call. | Direct helper misuse/malformed stored results not covered; low exposure because helper is internal and exported for sign orchestration only. | **HARDEN IF B5 adds any new caller or explicit replay entry point.** If no new caller: leave code untouched and test public behavior. If exposed: verify requestHash and persisted rows/result exactly like other finance commands. |
| B5-G11 | B4 `allocationId` belongs to project checked before claim; WIP release trusts revenue original allocation IDs which DB constrains. Existing wrong-project B4 tests cover allocation; R01 covers ledger result, not a forged cross-project revenue/release row through service. | Cross-project release contamination proof absent, though DB invariants likely reject. | **NO CODE EXPECTED.** Attempt wrong-project allocation/revenue through supported paths → reject/rollback; optionally DB trigger negative only if a supported path cannot reach it. |

## 4. Proposed minimal B5.2 decision package

### Reuse unchanged
`acceptanceActs.sign` orchestration, `postAcceptanceActRevenue`, core `releaseWipForSignedAct` net-WIP calculation and paired row creation, `reverseRevenue` linkage, `reverseCostEvent` guard, B4 location decision, designer-bonus COGS path, and existing result projection.

### Minimal candidate code changes (only after Vera approves policies/tests)
1. **Closed period (B5-G06):** first add failing real-PG test; change code only if proof shows partial commit or non-domain error. Prefer existing DB guard/mapping over new lock or schema.
2. **Correction/re-release (B5-G07):** recommended no code in B5.2 for automatic re-release; record behavior as approved limitation and defer credit/reissue to FIN-D. Changing this requires explicit policy and generation design.
3. **Optional replay hardening (B5-G10):** only if release gets a new caller/API. No refactor of current sign-only use otherwise.
4. **No new migration expected** for the approved B4→sign happy path; no new columns/statuses unless policy or failing test proves need.

### Proposed B5.2 acceptance slices after decision
- B5.2a tests only for G01/G02/G03/G05/G09/G11 (expect no code changes).
- B5.2b test-first G06 closed-period behavior; patch only as required.
- B5.2c lock in G08 control example and G04/G07 approved policies.
- Run FIN-R01 cost and designer-bonus suites plus full FIN-B.4 regression unchanged before requesting B5.2 review.

## 5. Questions for Vera's B5.2 decision
1. Approve G07 minimal policy: revenue reversal restores WIP, act stays signed/immutable, no auto re-release in B5; only approved cost reversal unwinds, further reissue/credit belongs to FIN-D.
2. Approve G04 policy: allocated SCRAP/WRITE_OFF follows the same WIP→sign release rule as materials (already structurally included).
3. Approve G10 as no code unless a new replay/caller is introduced.
4. Confirm G06 expected result: closed current period blocks signing whole transaction; after approved reopen one sign succeeds.

No source files changed by this audit. Only this evidence document is added.
