# OPS-FIX-03E — server/API authorization verification evidence (E.2/E.4)

Evidence for the server-side least-privilege authorization package. E.3 UI/browser work is tracked separately; this bundle does not claim final E acceptance.

Final server/smoke SHA: 8bd7a78ccd5b5c257174d6f7acac100e0e0df60c, branch wip/ops-fix-03e.
Runtime code identical to locally executed verification checkout c645b6859465eaa50f6c4f35462965e16137ab78 (and runtime baseline 45c2d2b93a61d70eeb16fb6a7993f2ecb2ae62f4). Changes c645→8bd are smoke-pilot test contract only. Targeted tests baseline d65d2608.

- Clean unified_crm_03e_verify cloned from clean accepted D8 snapshot; 81 migrations already current, 110 tables, allocation/history empty. No schema change in E.
- Preflight on c645: prisma validate0, migrate status0, generate0, tsc0, full Vitest exit0 (130 passed/7 skipped files, 1595 passed/10 skipped tests), Next build0.
- Seed through guarded operations script exit0: E4_BASE_FIXTURE_SEED_PASS (9 synthetic single-role accounts, 3 owned projects with locked BOMs, 3 empty stock cards, partner, unmatched mail+attachment). Credentials were written only to a local wx file outside repo and are not included.
- Isolated loopback SMTP/IMAP fixture ports 2525/2993; Next 127.0.0.1:3173 health200.
- opsfix03e-live.py exit0; all 24 required markers observed, missing=[] (markers.json). Includes scoped roles/ownership, mixed atomic field denial, mail loopback auth/replay/attachment, W addressed replay/cancel/reserve/completion races, revoke/demotion/role races, allocation contention, D8 immutable audit/rollback/retention, PostgreSQL lock edges and object lock order.
- Sanitized counts (sanitized-counts.json): Users11→20, Projects3→6, BOM3→6, WarehouseItems0→3, Reservations0→9, WarehouseTransactions0→21, Allocations0→10, AllocationHistory0→12, Mail5→8, Attachments4→6.
- Final CI run50955827988 on exact8bd7a78c SUCCESS: image build, types/tests, pilot scenario and backup recovery. Legacy markers OPS03C3_CANCEL, OPS03C2_MAIL_HISTORY, OPS03C1_TERMINAL x2, E04_RESTORE x2 present. Previous CI failures were legacy smoke expectations for new policy: supply start expected409 now correctly403; stage creation manager expected404 now correctly403; three missing parentheses in smoke edit fixed; purchase-request concealment foreign=absent404 restored. Final log ci-50955827988.txt.
- server.err.log contains expected injected audit history CHECK failure producing intentional 500 to verify atomic allocation+audit rollback. No unexpected live harness failure.
- Source logs were PowerShell UTF-16; publish copies normalized UTF-8 without changing content. No credentials/cookies/DSNs in bundle.

Not yet included: E.3 UI capability alignment, browser screenshots at 360/768/1440, full D8/manual matrix acceptance and Vera final verdict. Main/fix/production/UAT08 untouched.
