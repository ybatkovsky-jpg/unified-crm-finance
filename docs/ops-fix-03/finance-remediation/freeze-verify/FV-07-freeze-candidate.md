# FV-07 — Exact Freeze candidate identifier

Candidate: the evidence commit whose tree contains this file, the FREEZE-VERIFY docs package and oracle-prototype v5 48-test clean log. Exact full commit SHA is reported in the review message to Vera and is reproducible as `git -C D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence rev-parse HEAD` on branch `acceptance/opsfix-03g-evidence`. (A file cannot contain its own commit SHA; no later doc commit will alter the candidate before review.)

- Evidence branch: `acceptance/opsfix-03g-evidence`
- Preceding accepted evidence: `bfde0d7d8cad7f48de50ed4c02ad6071b918dc14` (PLAN.4 final design)
- Candidate runtime baseline: `a136bdfc82630187ba3d9889c99db4657cfd2233` unchanged; wip HEAD `3ec43bace3d8e878439bd779ca10304856e5c004` runtime-identical to baseline (prior test harness only).
- Candidate oracle clean log: 48/48 OK, exit_code=0, file hashes listed FV-06.
- Scope: docs/static audit/pure-oracle only. No Prisma/runtime/schema/migrations/data modifications in this candidate. Owner new decision FREEZE-04 recorded FV-01 for canonical log.

Schema & Oracle Freeze status: **HOLD pending Vera acceptance of this exact candidate**. If Vera requests any further correction, candidate SHA changes and must be re-submitted; no old candidate can be treated as frozen implementation baseline. No runtime implementation authorized by this identifier.
