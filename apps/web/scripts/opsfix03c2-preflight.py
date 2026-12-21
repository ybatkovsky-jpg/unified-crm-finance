"""Run on a disposable local clone only. No credentials in evidence."""
import hashlib, json, os, re, sys
from urllib.parse import urlsplit
import psycopg2
from psycopg2 import sql

env = os.environ
if not __debug__:
    raise RuntimeError("Python assertions required")
mode = sys.argv[1]
dsn = env["OPS03C_DSN"]
u = urlsplit(dsn)
assert u.scheme in ("postgres", "postgresql") and u.hostname in ("127.0.0.1", "localhost")
assert not u.query and not u.fragment
dbname = u.path[1:]
assert dbname=="unified_crm_03c2_verify" and mode in ("before","after")
db = psycopg2.connect(dsn)
db.set_session(readonly=True, isolation_level="REPEATABLE READ")
cur = db.cursor()

def rows(query, args=()):
    cur.execute(query, args)
    return cur.fetchall()

def scalar(query, args=()):
    return rows(query, args)[0][0]

assert scalar("select current_database()") == dbname
assert scalar("select current_schema()") == "public"
print(json.dumps(dict(mode=mode, db=dbname, sha=env["OPS03C_SHA"])), flush=True)
outbox = "ProductionWorkflowOutbox"
idem = "ProductionOperationIdempotency"

def history():
    cur.execute("SET LOCAL TIME ZONE 'UTC'")
    cur.execute("SET LOCAL DateStyle TO 'ISO, YMD'")
    cur.execute("SET LOCAL extra_float_digits = 3")
    cur.execute("SET LOCAL bytea_output = 'hex'")
    tables = [t for t, in rows("""select tablename from pg_tables
        where schemaname='public' and tablename <> '_prisma_migrations' order by 1""")]
    assert {"Production","Project","Task","ProductionStage"} <= set(tables)
    assert {outbox,idem,"ProductionMail"} <= set(tables)
    assert ("ProductionHistory" in tables)==(mode=="after")
    migrations=[r[0] for r in rows('select migration_name from "_prisma_migrations" where finished_at is not null and rolled_back_at is null order by 1')]
    assert scalar('select count(*) from "_prisma_migrations" where finished_at is null and rolled_back_at is null')==0
    print("statuses",rows('select status,count(*) from "Production" where "deletedAt" is null group by status'))
    print("mail on deleted",scalar('select count(*) from "ProductionMail" m join "Production" p on p.id=m."productionId" where p."deletedAt" is not null'))
    result = {}
    for table in tables:
        expr=sql.SQL("to_jsonb(t)")
        digest = hashlib.sha256()
        n = 0
        with db.cursor(name="ops03c2_history") as stream:
            stream.execute(sql.SQL('select ({})::text collate "C" from public.{} t order by 1').format(expr,sql.Identifier(table)))
            for value, in stream:
                raw = value.encode("utf8")
                digest.update(len(raw).to_bytes(8,"big") + raw)
                n += 1
        result[table] = [n,digest.hexdigest()]
    assert result["Production"][0] > 0 and result["Project"][0] > 0
    shot = dict(db=dbname, sha=env["OPS03C_SHA"], tables=result,migrations=migrations)
    if mode == "after":
        with open(sys.argv[2], encoding="utf8") as inp:
            before = json.load(inp)
        assert before["db"] == dbname and before["sha"] == shot["sha"]
        old = before["tables"]
        assert set(result) == set(old) | {"ProductionHistory"}
        assert sorted(before["migrations"]+["20261223090000_production_history"])==migrations
        assert {"c2_production","c2_stage","c2_mail","c2_history_rows","c2_history_truncate"}<={r[0] for r in rows("select tgname from pg_trigger where not tgisinternal and tgenabled='O'")}
        for t in set(result)-set(old):
            assert result[t][0] == 0
        changed = [t for t in old if result[t] != old[t]]
        print(json.dumps(dict(changed=changed, tables=len(old))))
        assert not changed, changed
    with open(sys.argv[-1], "x", encoding="utf8") as out:
        json.dump(shot,out,indent=2,sort_keys=True)
    print("C2-HISTORY",mode,len(result))

import subprocess
from pathlib import Path
def git(*args):
    return subprocess.check_output(["git",*args]).decode("utf8").strip()
assert git("rev-parse","HEAD")==env["OPS03C_SHA"] and not git("status","--porcelain","--untracked-files=no")
top=Path(git("rev-parse","--show-toplevel"))
pattern=re.compile(r'''(?ix)
 \b(?:production|productionStage|productionMail|productionHistory)\s*\.\s*(?:create|upsert|update|delete)\w*\s*\(
 | \bproductions\s*\.\s*(?:create|update|delete|move|complete|start|softDelete)\w*\s*\(
 | \b(?:update|insert\s+into|delete\s+from|truncate)\s+(?:public\.)?"Production(?:Stage|Mail|History)?"
 | \bProduction(?:Stage|Mail)?\s*:\s*\{\s*(?:create|update|delete|connect|disconnect|upsert)
 | \b(?:storeIncomingMail|attachIncomingMail|syncProductionMailbox|productionContext|finishOutgoingMail|createOutgoingMail)\s*\(
''')
for name in git("-C",str(top),"ls-files","-z").split("\0"):
    if not name or Path(name).suffix not in (".ts",".tsx",".mjs",".js",".py",".sql",".go") or "/migrations/" in name: continue
    body=(top/name).read_text(encoding="utf-8-sig",errors="replace")
    hits=[body.count("\n",0,m.start())+1 for m in pattern.finditer(body)]
    if hits: print("REVIEW",name,hits)
history()
db.close()
