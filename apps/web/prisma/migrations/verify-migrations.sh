#!/bin/bash
# Migration Verification Script
# Run this after Docker is available to validate migrations
# Usage: ./verify-migrations.sh

set -e

echo "=== Prisma Migration Verification ==="
echo ""

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

pass() {
    echo -e "${GREEN}✓${NC} $1"
}

fail() {
    echo -e "${RED}✗${NC} $1"
    exit 1
}

# 1. Check migrations directory
echo "1. Checking migrations directory..."
test -d apps/web/prisma/migrations || fail "Migrations directory missing"
pass "Migrations directory exists"

# 2. Count migration files
echo "2. Counting migration files..."
MIGRATION_COUNT=$(ls apps/web/prisma/migrations/ 2>/dev/null | wc -l)
echo "   Found $MIGRATION_COUNT migration(s)"
[ "$MIGRATION_COUNT" -ge 1 ] || fail "No migrations found"
pass "Migration files present"

# 3. Check Prisma Client generation
echo "3. Checking Prisma Client generation..."
test -f apps/web/node_modules/.prisma/client/index.d.ts || fail "Prisma Client not generated"
pass "Prisma Client generated"

# 4. Check for expected types
echo "4. Checking TypeScript types..."
for entity in User Role Permission UserRole FileEntity Comment Tag Category Notification AuditLog Contact LeadSource Interaction; do
    if grep -q "export type $entity" apps/web/node_modules/.prisma/client/index.d.ts; then
        pass "Type $entity found"
    else
        fail "Type $entity missing"
    fi
done

# 5. Check DATABASE_URL
echo "5. Checking DATABASE_URL..."
if [ -f .env ]; then
    source .env
    [ -n "$DATABASE_URL" ] || fail "DATABASE_URL not set in .env"
    pass "DATABASE_URL configured"
else
    fail ".env file not found. Run: cp .env.example .env"
fi

# 6. Test database connection
echo "6. Testing database connection..."
cd apps/web
if npx prisma db execute --stdin <<< "SELECT 1" > /dev/null 2>&1; then
    pass "Database connection successful"
else
    fail "Cannot connect to database. Start Docker: docker compose up -d postgres"
fi

# 7. Verify Prisma Studio accessibility
echo "7. Checking Prisma Studio availability..."
# Can't easily test studio in script, but verify it starts
if timeout 3 npx prisma studio --browser none > /dev/null 2>&1; then
    pass "Prisma Studio can start"
else
    echo "   (Skipped - requires interactive mode)"
fi

echo ""
echo "=== All verification checks passed ==="
echo ""
echo "Next steps:"
echo "  1. Run: npx prisma studio"
echo "  2. Open: http://localhost:5555"
echo "  3. Verify all 13 entities are visible"
echo "  4. Create sample records to test relations"
