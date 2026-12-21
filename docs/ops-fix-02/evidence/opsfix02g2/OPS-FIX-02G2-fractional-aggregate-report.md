# OPS-FIX-02G.2 — exact fractional writeoff aggregation

Runtime commit `fc7593b7f71c53b37201583329c572c70933f377`, branch `fix/warehouse-integrity`, parent5911bb0. Scope only WH-REV-02 residual; no new functionality/migrations. Main not touched.

## Real PostgreSQL reproduction on pre-fix5911bb0

- Fixture from prior isolated `unified_crm_uat07_final` harness: BOMItem `87c2ef0d-39f4-4039-a938-55331b3ae3e8` spec quantity5 price100, stock card `7a46a61b-78d9-46d8-9064-30eeddd4ffce`; manager-a owns project.
- Sequential API `out` quantities0.1→201,0.2→201,0.3→201. PostgreSQL direct `SELECT sum(quantity)` = **0.6000000000000001** (not exact0.6). Next correct out0.4→**400** `Некорректное количество: used specification quantity (не более 6 знаков после запятой)` — a valid cumulative0.6+0.4 below spec5 was blocked because Prisma `aggregate(_sum.quantity)` summed float before micro conversion. Confirms Vera's reported defect on real PostgreSQL (triggered on next valid operation with these rows).
- Saved pre-fix evidence: `opsfix02g2-repro.json`/console: BOM/stock IDs, first three responses201 and DB stored out rows[0.1,0.2,0.3]. Raw Prisma probe output captured aggregate0.6000000000000001 `roundtrip=false` separately in report notes.

## Fix

`warehouse.ts`: removed `warehouseTransaction.aggregate(_sum.quantity)` from BOM writeoff path. Fetch `findMany({where:{type:'out',bomItemId},select:{quantity:true}})`, parse every stored quantity strictly to safe integer micros, add via `safeAddMicros` in exported `sumWarehouseQuantitiesMicros`; compare exact integer total+input against specification micros. No floating aggregate remains in warehouse. Broader search of `src/lib/db` for `warehouseTransaction.aggregate`, `warehouseReservation.aggregate`, `warehouseItem.aggregate`, `_sum:{quantity}` found only this one occurrence. Other reservation reductions already converted to integers in G.1; no other DB-side quantity aggregates in stock paths.

Unit regression added: `sumWarehouseQuantitiesMicros([0.1,0.2,0.3])===600000`, `[0.1,0.2]===300000`, overflow `[9007199254.74099,1]` throws. File `warehouse-integrity-hardening.test.ts` now10 tests; purchase-demand11 remain green.

## Live verification after fix on final build fc7593b (real PostgreSQL, same data)

- Next previously-rejected valid `out0.4`→**201**. Used rows now[0.1,0.2,0.3,0.4] exact decimal total1.0.
- Additional probe4.4→409 because it would total5.4>spec5 (correct rejection). Below-limit probe0.000001→201 because used1.000001<5 (correct acceptance).
- Sent exact remaining **3.999999**→**201**; Decimal sum of all stored out rows exactly **5.000000**. Immediately next `out0.000001`→**409** `Превышено количество по спецификации…`; rows unchanged after reject. Exact-limit and one-micro excess verified on PostgreSQL. Results `opsfix02g2-limit-check.json`, console`opsfix02g2-limit-console.txt`.
- Rerun full UAT-07 API `uat07_02g2_api.py` on final build: **11/11 PASS**. `uat07-02g2-results.json`, fixtures, console.
- Rerun independent UAT-06 regression on fresh `unified_crm_uat06_02g2` original TEMPLATE + all migrations, new server3155 same final build: **10/10 PASS** (`opsfix02g2-uat06-results.json`, fixtures, console).
- Real Chrome fresh process, final build: **14/14 PASS**, events only benign favicon404 + expected400 insufficient. No unexpected error. Results `uat07-ui-results.json`, console`uat07-02g2-ui-console.txt`.
- `npx tsc --noEmit` exit0; `npm test` **1236 passed /10 skipped**,113 files passed+7 skipped; production build exit0. CI run50801867440 onfc7593b launched; result recorded separately.
- No merge/rebase/deploy; main externally0d9393e untouched.

## OPS-FIX-02G.2 final CI SUCCESS

- Final HEAD `fc7593b7f71c53b37201583329c572c70933f377`; CRM container run **50801867440 — SUCCESS** (build image, in-container type/tests, full smoke-pilot, backup recovery). Log `opsfix02g2-ci-watch.log`.
- Final evidence on fc7593b: real PostgreSQL fractional reproduction pre-fix; post-fix previously rejected0.4 accepted; exact total5.000000 accepted201; excess1micro rejected409 rows unchanged; UAT0711/11, UAT06 fresh clone10/10, UI14/14 clean only favicon404+expected400, Vitest1236 passed/10 skipped, tsc/build exit0.
- Ready for Vera final verdict on WH-REV-02/OPS-FIX-02. No merge/rebase/deploy.
