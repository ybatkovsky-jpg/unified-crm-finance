# FIN-08 — determinism and no-side-effect evidence (four DBs)

Candidate `3ec43bac...`; run `r20261223-g4b2-02`. For each independent DB final state: two GET `/api/projects/{id}/finances` with no business operation between; before first GET baseline after allowing prior async notification effects to settle. Full public-schema snapshot before GET1, after GET1, after GET2.

| DB | read1==read2 API | raw facts equal | snapshot digest before | after1 | after2 | all equal | tables | rows | AuditLog included | Transaction included | independent formula recompute |
|---|---|---|---|---|---|---|---:|---:|---|---|---|
| material | true | true | `26ec4f7e5e0f4aa2d90a10e5978b75b08eddb7d5305a1b5a90116b192b91a056` | `26ec4f7e5e0f4aa2d90a10e5978b75b08eddb7d5305a1b5a90116b192b91a056` | `26ec4f7e5e0f4aa2d90a10e5978b75b08eddb7d5305a1b5a90116b192b91a056` | true | 111 | 348 | true | true | true |
| delivery | true | true | `6e14a81708c92a801458f544eae9491c36a0cee0f47348de899c7a3099af2aa1` | `6e14a81708c92a801458f544eae9491c36a0cee0f47348de899c7a3099af2aa1` | `6e14a81708c92a801458f544eae9491c36a0cee0f47348de899c7a3099af2aa1` | true | 111 | 260 | true | true | true |
| install | true | true | `0da2081392fd801bd2cb348cbe9ba60336cdc1d6d545e4643a70d64abc9ec917` | `0da2081392fd801bd2cb348cbe9ba60336cdc1d6d545e4643a70d64abc9ec917` | `0da2081392fd801bd2cb348cbe9ba60336cdc1d6d545e4643a70d64abc9ec917` | true | 111 | 258 | true | true | true |
| bonus | true | true | `3b1edcfaca153f82b0d30c8087fe9bcac1b4520bbbbae2fa5f07870285f0bd6c` | `3b1edcfaca153f82b0d30c8087fe9bcac1b4520bbbbae2fa5f07870285f0bd6c` | `3b1edcfaca153f82b0d30c8087fe9bcac1b4520bbbbae2fa5f07870285f0bd6c` | true | 111 | 260 | true | true | true |

`stableRepeatedRead=true` for all four; `independentRecomputeExactMatch=true` for all four; all cash reconciliations exact in every state. API vs oracle comparison includes income, expense, profit, margin, transactionCount and six breakdown components plus warehouseIssues details. No unexplained discrepancy, no HTTP 500; no mutation during the checked GET window.

Process note: an earlier delivery run on predecessor `c81914a0` reported `FIN_08_NONDETERMINISTIC` because pending asynchronous payment notification rows arrived after the baseline snapshot. The report is preserved in `iterations/delivery-fin08-async-notification/report.json`. This was a test-baseline timing defect, not a GET side effect or runtime defect. Test-only fix `3ec43bac` waits for prior async effects to settle before taking the baseline; fresh full reruns of all four DBs passed. No assertions were weakened; all tables remain included.
