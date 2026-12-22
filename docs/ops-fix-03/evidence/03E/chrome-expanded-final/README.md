# Expanded E3 Chrome verification — final PASS 47/47

Exact executable candidate/harness 6268290d1566569edb804e4028a6fe4cb78e3799, docs evidence candidates after it may be docs-only. Runtime code identical to verified 44ec060cbdc3b5b53635ac5b152cc7d5f2027c44 (plus earlier 422110f0/9d399c94); changes after44 are harness test code only. Runtime baseline preflight tsc0, full Vitest1600passed/10skipped (131 files passed/7 skipped), Next build0.

Fresh clean D8 clone unified_crm_03e_verify, guarded seed exit0, exact UI build served on loopback3173 health200. python scripts/opsfix03e-chrome.py exit0 with all markers:
- E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS 27
- E3_CHROME_MANAGER_WRITE_FOREIGN_PASS 6
- E3_CHROME_REVOKED_MANAGER_PASS 3
- E3_CHROME_COMBINED_ROLE_PASS 3
- E3_CHROME_PARTNER_MAIL_CONTROLS_PASS 5
- E3_CHROME_WAREHOUSE_ADDRESSED_PASS 1
- E3_CHROME_PARTNER_CONFIRM_PASS 1
- E3_CHROME_KEYBOARD_FOCUS_PASS 1

report.json: sha matches626,47 reports all PASS. 39 PNG (39KB–176KB). Cases include actual positive manager date save+API readback, foreign navigation/data concealment, real demotion revoked open session with visible nonempty denial and state unchanged, combined M+T dates only own, partner/mail controls per role, UI W reserve201/issue201/excess409 visible feedback/unchanged stock, supply partner confirmation persisted after reload, keyboard dialog focus trap cycles inside and Escape restores trigger focus.

Real product defects found by expanding Chrome and fixed before final: revoked-manager empty error paragraph due missing message in ApiClientError/401 -> fixed9d399c94+5c20690c and retested; combined M+T showed dates editor on foreign project -> fixed422110f0+44ec060c and retested. Other retries were harness expectations/timing only: role PATCH response shape+restore, dialog role, alert strict-mode, allocation quantity, async disclosure/focus guards. Initial matrix evidence is separate under ../chrome-initial/ accepted at47903887.

Known scope boundary per Vera runbook: actual mail mutations send/sync/attach and denied partner confirmation clicks were not part of this matrix; server E4 live24/24 covers API/loopback mail auth/replay. Final container CI and Vera verdict tracked separately. No main/fix/prod/UAT08 changes.

Final exact-SHA CI run50973324946 on6268290d: SUCCESS; image build, types/tests, pilot and backup recovery passed. Legacy smoke markers OPS03C3_CANCEL, OPS03C2_MAIL_HISTORY, OPS03C1_TERMINAL x2, E04_RESTORE x2 present. Full log attached ci-50973324946.txt.
