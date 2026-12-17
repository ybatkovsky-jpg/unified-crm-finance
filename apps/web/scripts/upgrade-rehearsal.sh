#!/usr/bin/env bash
# Isolated GitHub Actions service only. Do not execute against staging or production.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${CRM_UPGRADE_TEST:-}" = 1
[[ "${POSTGRES_CONTAINER:-}" =~ ^[a-f0-9]{64}$ ]]
[[ "${DATABASE_URL:-}" =~ ^postgresql://postgres@127\.0\.0\.1:[0-9]+/crm_upgrade_ci$ ]]
test "$(docker exec "$POSTGRES_CONTAINER" psql -X -qAt -U postgres -d crm_upgrade_ci -c 'SELECT current_database()')" = crm_upgrade_ci
test "$(git -C "$LEGACY_ROOT" rev-parse HEAD)" = d156d23ca75a6e67fff42cb4e49d18d619d7984c
out="$RUNNER_TEMP/upgrade-evidence"
mkdir -p "$out"
export AUTH_SECRET="$(openssl rand -hex 32)"
export CRM_BOOTSTRAP_ADMIN_PASSWORD="$(openssl rand -hex 24)"
echo "::add-mask::$AUTH_SECRET"
echo "::add-mask::$CRM_BOOTSTRAP_ADMIN_PASSWORD"
export CRM_BOOTSTRAP_ADMIN_EMAIL=upgrade-admin@pilot.test
unset SESSION_COOKIE_SECURE
trap 'docker rm -f upgrade-candidate upgrade-legacy >/dev/null 2>&1 || true; rm -f "$RUNNER_TEMP/upgrade-before.dump" "$RUNNER_TEMP/upgrade-after.dump"' EXIT
sql(){ local db="$1"; shift; docker exec -i "$POSTGRES_CONTAINER" psql -X -qAt -U postgres -d "$db" -v ON_ERROR_STOP=1 "$@"; }
migrate(){ local image="$1" db="$2"; docker run --rm --network host -e DATABASE_URL="${DATABASE_URL%/*}/$db" "$image" ./node_modules/.bin/prisma migrate deploy; }
manifest(){ local root="$1"; (cd "$root/apps/web/prisma/migrations"; for f in */migration.sql; do printf '%s\t%s\n' "${f%/migration.sql}" "$(sha256sum "$f" | cut -d' ' -f1)"; done) | LC_ALL=C sort; }
history(){ sql "$1" -F $'\t' -c 'SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name'; }
check_history(){ local db="$1" expected="$2" n="$3"; history "$db" > "$out/$db-history.tsv"; test "$(wc -l < "$out/$db-history.tsv")" -eq "$n"; diff -u "$expected" "$out/$db-history.tsv"; test "$(sql "$db" -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL')" = 0; }
preflight(){ local db="$1"; sql "$db" < apps/web/scripts/financial-preflight.sql > "$out/$db-financial.json"; jq -e '.blocker_findings==0 and (.checks|length)==30' "$out/$db-financial.json"; sql "$db" < apps/web/scripts/upgrade-preflight.sql > "$out/$db-duplicates.json"; jq -e 'all(.[]; .==0)' "$out/$db-duplicates.json"; }
snapshot(){ sql "$1" < apps/web/scripts/upgrade-snapshot.sql > "$2"; jq -e 'all(.[]; .!=null) and .transaction.amount==12.34 and .stock.quantity==12.5 and .project.contractAmount==1000' "$2"; }
restore(){ local db="$1" file="$2"; docker exec "$POSTGRES_CONTAINER" createdb -U postgres "$db"; docker exec -i "$POSTGRES_CONTAINER" pg_restore -U postgres --exit-on-error --dbname="$db" < "$file"; }
schema(){ docker exec "$POSTGRES_CONTAINER" pg_dump -U postgres --schema-only --no-owner --no-privileges "$1" | sed -E '/^\\(un)?restrict /d'; }
health(){ curl -fsS --retry 30 --retry-connrefused --retry-delay 2 "http://127.0.0.1:$1/api/health" | jq -e '.status=="UP" and .services.db=="OK"'; }
manifest "$LEGACY_ROOT" > "$out/expected-22.tsv"
manifest "$GITHUB_WORKSPACE" > "$out/expected-42.tsv"
test "$(wc -l < "$out/expected-22.tsv")" -eq 22
test "$(wc -l < "$out/expected-42.tsv")" -eq 42
comm -23 "$out/expected-22.tsv" "$out/expected-42.tsv" > "$out/changed-legacy.tsv"
test ! -s "$out/changed-legacy.tsv"
comm -13 "$out/expected-22.tsv" "$out/expected-42.tsv" > "$out/new-20.tsv"
test "$(wc -l < "$out/new-20.tsv")" -eq 20
migrate crm-upgrade-old crm_upgrade_ci | tee "$out/legacy-migrate.log"
check_history crm_upgrade_ci "$out/expected-22.tsv" 22
docker run --rm --network host -e DATABASE_URL -e CRM_BOOTSTRAP_ADMIN_EMAIL -e CRM_BOOTSTRAP_ADMIN_PASSWORD crm-upgrade-old ./node_modules/.bin/tsx prisma/seed.ts --pilot
sql crm_upgrade_ci < apps/web/scripts/upgrade-fixture.sql
preflight crm_upgrade_ci
cp "$out/crm_upgrade_ci-financial.json" "$out/before-financial.json"
cp "$out/crm_upgrade_ci-duplicates.json" "$out/before-duplicates.json"
snapshot crm_upgrade_ci "$out/before-snapshot.json"
schema crm_upgrade_ci > "$out/before-schema.sql"
docker exec "$POSTGRES_CONTAINER" pg_dump -U postgres -Fc crm_upgrade_ci > "$RUNNER_TEMP/upgrade-before.dump"
sha256sum "$RUNNER_TEMP/upgrade-before.dump" | cut -d' ' -f1 > "$out/before-backup.sha256"
# Verify old backup restoration BEFORE any upgrade; preserve it for rollback.
restore crm_upgrade_rollback "$RUNNER_TEMP/upgrade-before.dump"
check_history crm_upgrade_rollback "$out/expected-22.tsv" 22
snapshot crm_upgrade_rollback "$out/rollback-snapshot.json"
diff -u "$out/before-snapshot.json" "$out/rollback-snapshot.json"
schema crm_upgrade_rollback > "$out/rollback-schema.sql"
diff -u "$out/before-schema.sql" "$out/rollback-schema.sql"
preflight crm_upgrade_rollback
migrate crm-upgrade-new crm_upgrade_ci | tee "$out/upgrade-migrate.log"
check_history crm_upgrade_ci "$out/expected-42.tsv" 42
preflight crm_upgrade_ci
snapshot crm_upgrade_ci "$out/after-snapshot.json"
diff -u "$out/before-snapshot.json" "$out/after-snapshot.json"
diff -u "$out/before-financial.json" "$out/crm_upgrade_ci-financial.json"
# Required indexes must exist and be valid; offer migration can warn and skip.
sql crm_upgrade_ci -c "SELECT jsonb_agg(jsonb_build_object('name',c.relname,'valid',i.indisvalid,'unique',i.indisunique) ORDER BY c.relname) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname IN ('CommercialOffer_dealId_version_key','cashflow_one_active_invoice_plan','Task_templateId_plannedDate_key','Task_parentTaskId_key','Notification_unread_dedupe_key','WarehouseTransaction_purchaseRequestItemId_key','WarehouseTransaction_deliveryId_deliveryInvoiceItemId_key')" > "$out/required-indexes.json"
jq -e 'length==7 and all(.[]; .valid and .unique)' "$out/required-indexes.json"
# Compare upgraded catalog against clean candidate schema (42 migrations).
docker exec "$POSTGRES_CONTAINER" createdb -U postgres crm_upgrade_fresh
migrate crm-upgrade-new crm_upgrade_fresh | tee "$out/fresh-migrate.log"
check_history crm_upgrade_fresh "$out/expected-42.tsv" 42
schema crm_upgrade_ci > "$out/after-schema.sql"
schema crm_upgrade_fresh > "$out/fresh-schema.sql"
diff -u "$out/fresh-schema.sql" "$out/after-schema.sql"
# Restore upgraded database independently, check same historical rows and schema.
docker exec "$POSTGRES_CONTAINER" pg_dump -U postgres -Fc crm_upgrade_ci > "$RUNNER_TEMP/upgrade-after.dump"
sha256sum "$RUNNER_TEMP/upgrade-after.dump" | cut -d' ' -f1 > "$out/after-backup.sha256"
restore crm_upgrade_restored "$RUNNER_TEMP/upgrade-after.dump"
check_history crm_upgrade_restored "$out/expected-42.tsv" 42
snapshot crm_upgrade_restored "$out/restored-snapshot.json"
diff -u "$out/after-snapshot.json" "$out/restored-snapshot.json"
schema crm_upgrade_restored > "$out/restored-schema.sql"
diff -u "$out/after-schema.sql" "$out/restored-schema.sql"
preflight crm_upgrade_restored
# Actual candidate HTTP and rollback old image use separate restored DBs.
docker run -d --name upgrade-candidate --network host -e DATABASE_URL="${DATABASE_URL%/*}/crm_upgrade_restored" -e AUTH_SECRET -e PORT=3041 crm-upgrade-new
health 3041
node apps/web/scripts/check-upgrade-http.mjs 3041 candidate | tee "$out/candidate-http.json"
docker rm -f upgrade-candidate >/dev/null
docker run -d --name upgrade-legacy --network host -e DATABASE_URL="${DATABASE_URL%/*}/crm_upgrade_rollback" -e AUTH_SECRET -e PORT=3042 crm-upgrade-old
health 3042
node apps/web/scripts/check-upgrade-http.mjs 3042 legacy | tee "$out/rollback-http.json"
# No downgrade SQL; old schema restored from the pre-upgrade dump.
jq -n --arg sha "$GITHUB_SHA" '{sha:$sha,legacy:22,added:20,upgraded:42,fresh:42,restored:42,rollback:22,preflight:"pass",snapshotEquality:true,schemaEquality:true,backupRestore:true,rollbackOldImage:true,scope:"disposable CI synthetic database only"}' | tee "$out/result.json"
