# G4-01B.0 — Financial Diagnostics design (GO: design only)

Status: **G4-01B.0 ACCEPTED WITH CONDITIONS by Vera; G4-01B.1 implementation GO (candidate `a0505baf...`, review-only evidence under `G4-01B.1/`); G4-01B.2 execution and G4-01B financial acceptance HOLD; no runtime fix.** Basis: Vera G4-01A acceptance verdict and G4-01B.0 review (2026-12-23), at harness `db13ea41af888ee1caaa3c41032bf0bd6572b85d`, evidence `b1003b9c...`; runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233` unchanged. OWNER-01…07 remain unapproved; diagnostics do not approve them or financial policy.

G4-01A accepted observed facts (accepted evidence in [G4-01A](../G4.2/G4-01A/README.md); no financial PASS): confirmed cash spent 240,000.00 and cashResult 260,000.00, while `projectResult.expense` 300,000.00, `projectResult.profit` 200,000.00 and margin 40. Difference **60,000.00 = delivery 10,000 + installation 25,000 + designer bonus 25,000**. This is a runtime discrepancy observed, not yet a root-cause verdict. G4-01B.0 is designed to establish causal relationships, not to tune results toward a target profit.

## Documents

- [diagnostic-catalog.md](diagnostic-catalog.md) — FIN-01…FIN-08 scenario catalog with exact setup/operation states, independent observations and questions per case.
- [measurement-spec.md](measurement-spec.md) — independent measurement matrix (confirmed transactions, written-off material cost, supplier debt, projectResult components, fallback sources, discrepancy record); allowed vs not-allowed assertions; isolation/stop rules; proposed execution order and acceptance gates.
- [source-contract-map.md](source-contract-map.md) — read-only source map of current `projectResult`/order-finances/invoice/delivery/installation/bonus behavior at baseline `a136`; hypotheses to verify, not approved policy.

## Scope and boundaries

- **In scope for next-stage execution after Vera approval:** diagnostics only FIN-01…08 on synthetic disposable databases; independent raw facts and formula components; reproducible before/after snapshots.
- **Out of scope / HOLD:** runtime changes, merging/deploy/main/fix/production, formal UAT-08, G4-01B financial acceptance, G4-02…10, G5; approving OWNER decisions; real customer data; external mail; any SQL business mutation or fabricated payment/event.
- The observed 60k discrepancy and earlier unpaid-materials under-recognition hypothesis are tracked separately as **G4-FIN-01B** (runtime discrepancy observed) and **G4-FIN-01A** (runtime probe required) in [gap register](../gap-register.md). `G4-STOCK-01`, `G4-PROC-01`, `G4-OBS-01`, `G4-UI-01` remain OPEN/NOT CLOSED.
- No new harness is created by G4.1B.0; a later approved package may add diagnostics under test-only scope on a new exact SHA after Vera reviews this catalog.

## Proposed next gate

Vera reviews this G4-01B.0 catalog and names the approved diagnostic harness scope, files and fixture/DB policy. Only after that GO should a new test-only diagnostic script be implemented and run. G4-01A remains accepted/closed and should not be rerun unless explicitly requested (Vera said no rerun now).
