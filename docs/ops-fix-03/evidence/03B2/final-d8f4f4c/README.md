# OPS-FIX-03B — FINAL EVIDENCE FOR INDEPENDENT REVIEW

Runtime SHA: d8f4f4c86d38821333a861299457b7dbfbd67619
Runtime production code is identical to e55cb84a6823d483d190ee57e5afa047d3faaa18; d8f4f4c changes only the test harness apps/web/scripts/opsfix03b2-final.py (manual reservation notes). All test evidence is local execution by the executor; Vera's independent final acceptance must be explicit.

## Final checks on d8f4f4c
- tsc exit0
- full Vitest: 116 passed / 7 skipped files; 1247 passed / 10 skipped tests; exit0
- build exit0 (runtime e55cb84; identical after test-only d8 commit)
- CI 50834713788 on d8f4f4c SUCCESS
- isolated final regression exit0 on fresh DBs unified_crm_03b2_uat06_d509eaa9 and unified_crm_03b2_uat07_d509eaa9:
  - UAT-06 10/10 PASS
  - UAT-07 API 11/11 PASS incl exact WH-10 role matrix
  - WH-12 Chrome 14/14 PASS: in2 -> 7/0/7; reserve2 -> 7/2/5; out1 ->6/2/4; release1 ->6/1/5; out999 ->400 exact reason, state unchanged.

## Accepted earlier on unchanged runtime
- FENCE-01..04 on f3b44e7: PASS incl control Task write by stale consumer rolled back.
- FENCE-05 crash-after-claim: child exit86; recovery after real lease 289449ms; attempts1->2; processed; replay stable.
- FENCE-06 crash-after-effects: child exit86 after real Task changes; full Task snapshot before==after_crash; recovery after real lease 282369ms; attempts1->2 processed. Invalid first run excluded from numerator.
- Auth verify DB f3: 8 races PASS: B1-01 404, B1-02/03/logout 401, waiter pid28960, unchanged true; API strict key/conflict/actor/replay and closed-project semantics PASS.
- B1-18 history: before104 tables, apply two 03B migrations, after106, changed=[]; before/after JSON attached.
- Chrome responsive e55cb84: B1-14/15 widths360/768/1280/1440 scroll==client clipped0; B1-16/17 PASS; 17 screenshots attached.

## Evidence caveat
- The final d8 commit changes Python harness only. Runtime revocations/fencing already independently exercised on earlier runtime commits with unchanged production code. Vera stated repeating FENCE/auth/preflight is not required for this test-only patch.
- This summary is a facts bundle, not Vera's ACCEPTED verdict. Pending: Vera's final independent review of final evidence.
