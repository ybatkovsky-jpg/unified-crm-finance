"""B05.1 limited production-create authorization race harness.

Disposable local clone only. Does not change runtime or original B05 harness.
Tests all four revocations for fresh and replay commands, plus create-first
then revoke and strict/closed-project checks in one clean run.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import psycopg2
import requests

assert __debug__
e = os.environ
dsn = e["OPS03B_DSN"]
u = urlsplit(dsn)
assert u.scheme in ("postgres", "postgresql") and u.hostname in ("127.0.0.1", "localhost")
assert u.path == "/unified_crm_uat08_03b_verify" and not u.query and not u.fragment
origin = e["OPS03B_ORIGIN"]
assert re.fullmatch(r"http://127\.0\.0\.1:[1-9]\d{3,4}", origin)
sha = e["OPS03B_SHA"]
assert subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == sha
project, actor = e["OPS03B_PROJECT_ID"], e["OPS03B_ACTOR_ID"]
assert all(re.fullmatch(r"[a-zA-Z0-9_-]+", v) for v in (project, actor))

db = psycopg2.connect(dsn)
db.autocommit = True
cur = db.cursor()


def rows(q, args=()):
    cur.execute(q, args)
    return cur.fetchall()


def scalar(q, args=()):
    return rows(q, args)[0][0]


assert rows("select current_database()") == [("unified_crm_uat08_03b_verify",)]
assert rows('select "managerId" from "Project" where id=%s and "deletedAt" is null and status<>%s', (project, "completed")) == [(actor,)]
path = "/api/projects/" + project + "/productions"


def session(email, password):
    s = requests.Session()
    s.trust_env = False
    r = s.post(origin + "/api/auth/login", json={"email": email, "password": password}, headers={"Origin": origin}, timeout=15, allow_redirects=False)
    assert r.status_code == 200, (r.status_code, r.text[:200])
    return s, r.json()["user"]


admin, admin_user = session(e["ADMIN_EMAIL"], e["ADMIN_PASSWORD"])
assert "admin" in admin_user["roleCodes"] and admin_user["id"] != actor


def manager_login():
    s, user = session(e["MANAGER_EMAIL"], e["MANAGER_PASSWORD"])
    assert user["id"] == actor and user["roleCodes"] == ["manager_designer"], user
    return s


mgr = manager_login()


def req(client, verb, target, expected=None, **kw):
    headers = {"Origin": origin, **kw.pop("headers", {})}
    r = client.request(verb, origin + target, timeout=kw.pop("timeout", 15), allow_redirects=False, headers=headers, **kw)
    if expected is not None:
        assert r.status_code == expected, (target, expected, r.status_code, r.text[:240])
    return r


def footprint():
    return [rows('select to_jsonb(t)::text from "' + t + '" t order by id') for t in
            ("Production", "ProductionStage", "ProductionOperationIdempotency", "ProductionWorkflowOutbox")]


def command():
    key = str(uuid.uuid4())
    return {"title": "B51-" + key, "type": "PLATE", "materialMode": "our_materials", "idempotencyKey": key}


def verify(body, pid):
    assert rows('select id from "Production" where "projectId"=%s and title=%s', (project, body["title"])) == [(pid,)]
    assert rows('select "productionId" from "ProductionOperationIdempotency" where "actorId"=%s and "idempotencyKey"=%s', (actor, body["idempotencyKey"])) == [(pid,)]
    assert scalar('select count(*) from "ProductionStage" where "productionId"=%s', (pid,)) == 8
    assert rows('select status from "ProductionWorkflowOutbox" where "productionId"=%s', (pid,)) == [("processed",)]


def create_seed(session_obj):
    body = command()
    pid = req(session_obj, "POST", path, 201, json=body).json()["data"]["id"]
    verify(body, pid)
    return body, pid


def denied(reply, pid, title, key):
    text = reply.text
    assert "data" not in reply.json() and pid not in text and title not in text and key not in text, (reply.status_code, text[:240])


def patch_user(data, expected=200):
    return req(admin, "PATCH", "/api/users/" + actor, expected, json=data)


def wait_blocked(blocker_pid=None, blocked_by=None, timeout=8):
    deadline = time.monotonic() + timeout
    while True:
        q = "select pid from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()"
        args = []
        if blocker_pid is not None:
            q += " and %s=any(pg_blocking_pids(pid))"
            args.append(blocker_pid)
        if blocked_by is not None:
            q += " and %s=any(pg_blocking_pids(pid))"
            args.append(blocked_by)
        found = rows(q, tuple(args))
        if found:
            assert len(found) == 1, found
            return found[0][0]
        assert time.monotonic() < deadline, "PostgreSQL lock wait not observed"
        time.sleep(.025)


def lock_wait(pid):
    found = rows("select wait_event_type,wait_event from pg_stat_activity where pid=%s", (pid,))
    assert len(found) == 1 and found[0][0] == "Lock", (pid, found)
    return [found[0][0], found[0][1]]


events = []
reverse_events = []

# Original strict API and closed-project assertions in this same clean run.
sample = command()
sample_id = req(mgr, "POST", path, 201, json=sample).json()["data"]["id"]
verify(sample, sample_id)
snap = footprint()
for data, headers, code in [
    (dict(sample, idempotencyKey=None), {}, 400),
    ({k: v for k, v in sample.items() if k != "idempotencyKey"}, {}, 400),
    (sample, {"Idempotency-Key": str(uuid.uuid4())}, 400),
    (sample, {"X-Production-Actor": admin_user["id"]}, 409),
    (dict(sample, title="different"), {}, 409),
    (dict(sample, extra=True), {}, 400),
]:
    req(mgr, "POST", path, code, json=data, headers=headers)
    assert footprint() == snap
assert req(mgr, "POST", path, 201, json=sample).json()["data"]["id"] == sample_id
assert footprint() == snap
print("B51_STRICT_API_PASS", flush=True)
local = psycopg2.connect(dsn)
try:
    def set_status(old, new):
        with local, local.cursor() as c:
            c.execute("set local lock_timeout='2s'")
            c.execute('update "Project" set status=%s where id=%s and status=%s', (new, project, old))
            assert c.rowcount == 1
    original_status = scalar('select status from "Project" where id=%s', (project,))
    set_status(original_status, "completed")
    try:
        assert req(mgr, "POST", path, 201, json=sample).json()["data"]["id"] == sample_id
        req(mgr, "POST", path, 409, json=command())
        assert footprint() == snap
    finally:
        set_status("completed", original_status)
finally:
    local.close()
print("B51_CLOSED_PROJECT_PASS", flush=True)


def record(case, replay, status, **extra):
    item = dict(case=case, replay=replay, status=status, **extra)
    events.append(item)
    print(json.dumps(item, ensure_ascii=False), flush=True)


# B1-01: ownership transfer while fresh POST is observably blocked on Project row.
mgr = manager_login()
owner_sample, owner_seed = create_seed(mgr)
other_manager = admin_user["id"]
before = footprint()
blocker = psycopg2.connect(dsn)
try:
    with blocker.cursor() as bc:
        bc.execute('SELECT id FROM "Project" WHERE id=%s FOR UPDATE', (project,))
        assert bc.fetchone() == (project,)
    with ThreadPoolExecutor(max_workers=1) as pool:
        fresh = command()
        future = pool.submit(req, mgr, "POST", path, 404, json=fresh)
        post_pid = wait_blocked(blocker_pid=blocker.get_backend_pid())
        with blocker.cursor() as bc:
            bc.execute('UPDATE "Project" SET "managerId"=%s WHERE id=%s AND "managerId"=%s', (other_manager, project, actor))
            assert bc.rowcount == 1
        blocker.commit()
        reply = future.result(timeout=15)
        denied(reply, owner_seed, fresh["title"], fresh["idempotencyKey"])
        record("ownership-transfer", False, 404, post_pid=post_pid, blocker_pid=blocker.get_backend_pid(), unchanged=footprint() == before)
finally:
    try:
        blocker.rollback()
    except Exception:
        pass
    blocker.close()
try:
    assert rows('select "managerId" from "Project" where id=%s', (project,)) == [(other_manager,)]
    replay_reply = req(mgr, "POST", path, 404, json=owner_sample)
    denied(replay_reply, owner_seed, owner_sample["title"], owner_sample["idempotencyKey"])
    assert footprint() == before
    record("ownership-transfer", True, 404, unchanged=True)
finally:
    with db.cursor() as c:
        c.execute('UPDATE "Project" SET "managerId"=%s WHERE id=%s AND "managerId"=%s', (actor, project, other_manager))
        assert c.rowcount == 1
    mgr = manager_login()
assert req(mgr, "GET", "/api/productions/" + owner_seed, 200).json()["data"]["id"] == owner_seed
print("B51_CREATE_FIRST_OWNERSHIP_PRESERVED", flush=True)


def concurrent_user_mutation(case, change, restore, replay_seed, replay_id, expected_replay, new_expected):
    """Hold only a User row to pause the real admin PATCH after it owns the advisory lock.

    POST is then observably queued behind that PATCH; releasing the row lets PATCH
    commit before the actor is read. No Project row is held by this harness.
    """
    before = footprint()
    blocker = psycopg2.connect(dsn)
    patch_pid = None
    try:
        with blocker.cursor() as bc:
            bc.execute('SELECT id FROM "User" WHERE id=%s FOR UPDATE', (actor,))
            assert bc.fetchone() == (actor,)
        with ThreadPoolExecutor(max_workers=2) as pool:
            fp = pool.submit(req, admin, "PATCH", "/api/users/" + actor, None, json=change, timeout=20)
            patch_pid = wait_blocked(blocker_pid=blocker.get_backend_pid())
            fresh = command()
            fm = pool.submit(req, mgr, "POST", path, None, json=fresh, timeout=20)
            post_pid = wait_blocked(blocked_by=patch_pid)
            blocker.commit()
            pr = fp.result(timeout=15)
            assert pr.status_code == 200, (case, pr.status_code, pr.text[:200])
            rr = fm.result(timeout=15)
            assert rr.status_code == new_expected, (case, rr.status_code, rr.text[:240])
            denied(rr, replay_id, fresh["title"], fresh["idempotencyKey"])
        assert footprint() == before
        record(case, False, new_expected, patch_pid=patch_pid, post_pid=post_pid, unchanged=True)
    finally:
        try:
            blocker.rollback()
        except Exception:
            pass
        blocker.close()
    try:
        replay_reply = req(mgr, "POST", path, expected_replay, json=replay_seed)
        denied(replay_reply, replay_id, replay_seed["title"], replay_seed["idempotencyKey"])
        assert footprint() == before
        record(case, True, expected_replay, unchanged=True)
        assert rows('select id from "Production" where id=%s', (replay_id,)) == [(replay_id,)]
    finally:
        restore_reply = patch_user(restore)
        assert restore_reply.status_code == 200


# B1-02: demote manager to technologist; real PATCH holds advisory then waits on User row.
mgr = manager_login()
role_sample, role_seed = create_seed(mgr)
concurrent_user_mutation("role-demotion", {"roleCodes": ["technologist"]}, {"roleCodes": ["manager_designer"]}, role_sample, role_seed, 401, 401)
mgr = manager_login()
assert req(mgr, "GET", "/api/productions/" + role_seed, 200).json()["data"]["id"] == role_seed
assert scalar('select "isActive" from "User" where id=%s', (actor,)) is True
print("B51_CREATE_FIRST_ROLE_PRESERVED", flush=True)

# B1-03: deactivate; same independent PATCH/POST barrier, then reactivate.
deactivate_sample, deactivate_seed = create_seed(mgr)
concurrent_user_mutation("user-deactivation", {"isActive": False}, {"isActive": True}, deactivate_sample, deactivate_seed, 401, 401)
mgr = manager_login()
assert req(mgr, "GET", "/api/productions/" + deactivate_seed, 200).json()["data"]["id"] == deactivate_seed
print("B51_CREATE_FIRST_DEACTIVATION_PRESERVED", flush=True)

# logout/revocation wins: logout revokes the RefreshToken while a fresh/replay POST
# is observably waiting on the User row under the user-administration advisory lock.
logout_sample, logout_seed = create_seed(mgr)
for replay in (False, True):
    mgr = manager_login()
    before = footprint()
    body = logout_sample if replay else command()
    blocker = psycopg2.connect(dsn)
    try:
        with blocker.cursor() as bc:
            bc.execute('SELECT id FROM "User" WHERE id=%s FOR UPDATE', (actor,))
            assert bc.fetchone() == (actor,)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(req, mgr, "POST", path, None, json=body, timeout=20)
            post_pid = wait_blocked(blocker_pid=blocker.get_backend_pid())
            post_wait = lock_wait(post_pid)
            logout_client = requests.Session()
            logout_client.trust_env = False
            logout_client.cookies.update(mgr.cookies)
            logout_reply = req(logout_client, "POST", "/api/auth/logout", 200)
            assert logout_reply.status_code == 200
            blocker.commit()
            reply = future.result(timeout=15)
            assert reply.status_code == 401, (replay, reply.status_code, reply.text[:240])
            denied(reply, logout_seed, body["title"], body["idempotencyKey"])
            assert footprint() == before
            record(
                "logout-revocation", replay, 401,
                blocker_pid=blocker.get_backend_pid(), post_pid=post_pid, post_wait=post_wait,
                logout_status=200, logout_committed_before_post=True, unchanged=True,
            )
    finally:
        try:
            blocker.rollback()
        except Exception:
            pass
        blocker.close()
mgr = manager_login()
assert req(mgr, "GET", "/api/productions/" + logout_seed, 200).json()["data"]["id"] == logout_seed
print("B51_CREATE_FIRST_LOGOUT_PRESERVED", flush=True)


def reverse_create_wins(case, restore):
    """Create holds advisory/User/RefreshToken/Project; table lock pauses before idempotency insert.

    The competing access mutation is submitted only after the create is observed
    blocked by the harness's real PostgreSQL table lock. It must then wait on the
    create's already-held advisory, Project or RefreshToken lock. Releasing the
    table lock lets create commit 201 first, followed by the mutation 200.
    """
    global mgr
    mgr = manager_login()
    body = command()
    barrier = psycopg2.connect(dsn)
    created_pid = None
    try:
        barrier.autocommit = False
        with barrier.cursor() as bc:
            bc.execute('LOCK TABLE "ProductionOperationIdempotency" IN SHARE MODE')
            barrier_pid = barrier.get_backend_pid()
        with ThreadPoolExecutor(max_workers=2) as pool:
            create_future = pool.submit(req, mgr, "POST", path, None, json=body, timeout=30)
            create_pid = wait_blocked(blocker_pid=barrier_pid, timeout=12)
            create_wait = lock_wait(create_pid)
            if case == "ownership-transfer":
                mutation_future = pool.submit(req, admin, "PATCH", "/api/projects/" + project, None, json={"managerId": admin_user["id"]}, timeout=30)
            elif case == "role-demotion":
                mutation_future = pool.submit(req, admin, "PATCH", "/api/users/" + actor, None, json={"roleCodes": ["technologist"]}, timeout=30)
            elif case == "user-deactivation":
                mutation_future = pool.submit(req, admin, "PATCH", "/api/users/" + actor, None, json={"isActive": False}, timeout=30)
            elif case == "logout-revocation":
                logout_client = requests.Session()
                logout_client.trust_env = False
                logout_client.cookies.update(mgr.cookies)
                mutation_future = pool.submit(req, logout_client, "POST", "/api/auth/logout", None, timeout=30)
            else:
                raise AssertionError(case)
            mutation_pid = wait_blocked(blocked_by=create_pid, timeout=12)
            mutation_wait = lock_wait(mutation_pid)
            assert not create_future.done() and not mutation_future.done()
            barrier.commit()
            create_reply = create_future.result(timeout=20)
            mutation_reply = mutation_future.result(timeout=20)
        assert create_reply.status_code == 201, (case, create_reply.status_code, create_reply.text[:240])
        assert mutation_reply.status_code == 200, (case, mutation_reply.status_code, mutation_reply.text[:240])
        created_pid = create_reply.json()["data"]["id"]
        verify(body, created_pid)
        if case == "ownership-transfer":
            assert rows('select "managerId" from "Project" where id=%s', (project,)) == [(admin_user["id"],)]
        elif case == "role-demotion":
            assert rows('select r.code from "Role" r join "UserRole" ur on ur."roleId"=r.id where ur."userId"=%s', (actor,)) == [("technologist",)]
        elif case == "user-deactivation":
            assert scalar('select "isActive" from "User" where id=%s', (actor,)) is False
        else:
            pass
        after_create = footprint()
        denied_code = 404 if case == "ownership-transfer" else 401
        new_command = command()
        rnew = req(mgr, "POST", path, None, json=new_command)
        rreplay = req(mgr, "POST", path, None, json=body)
        assert rnew.status_code == denied_code, (case, rnew.status_code, rnew.text[:240])
        assert rreplay.status_code == denied_code, (case, rreplay.status_code, rreplay.text[:240])
        denied(rnew, created_pid, new_command["title"], new_command["idempotencyKey"])
        denied(rreplay, created_pid, body["title"], body["idempotencyKey"])
        assert footprint() == after_create
        verify(body, created_pid)
        event = dict(
            case=case, order="create-first", createStatus=201, mutationStatus=200,
            createPid=create_pid, barrierPid=barrier_pid, mutationPid=mutation_pid,
            createWait=create_wait, mutationWait=mutation_wait,
            denied=[denied_code, denied_code], unchanged=True,
        )
        reverse_events.append(event)
        print(json.dumps(event, ensure_ascii=False), flush=True)
    finally:
        try:
            barrier.rollback()
        except Exception:
            pass
        barrier.close()
        restore()
        if created_pid is not None:
            mgr = manager_login()
            assert req(mgr, "GET", "/api/productions/" + created_pid, 200).json()["data"]["id"] == created_pid


reverse_create_wins(
    "ownership-transfer",
    lambda: req(admin, "PATCH", "/api/projects/" + project, 200, json={"managerId": actor}),
)
reverse_create_wins(
    "role-demotion",
    lambda: req(admin, "PATCH", "/api/users/" + actor, 200, json={"roleCodes": ["manager_designer"]}),
)
reverse_create_wins(
    "user-deactivation",
    lambda: req(admin, "PATCH", "/api/users/" + actor, 200, json={"isActive": True}),
)
reverse_create_wins("logout-revocation", lambda: None)
print("B51_REVERSE_CONCURRENT_PASS", len(reverse_events), flush=True)
print("B51_LOGOUT_RACE_PASS", flush=True)

# Final integrity: all eight main cases plus four concurrent reverse cases, no errors/timeouts.
assert len(events) == 8, events
assert len(reverse_events) == 4, reverse_events
assert [x["order"] for x in reverse_events] == ["create-first"] * 4
assert all(x["createStatus"] == 201 and x["mutationStatus"] == 200 for x in reverse_events)
assert sum(x["status"] == 404 for x in events) == 2
assert sum(x["status"] == 401 for x in events) == 6
assert rows("select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock'") == [(0,)]
print(json.dumps({
    "sha": sha, "mainCases": len(events), "reverseCreateFirstSequential": 4,
    "reverseConcurrent": len(reverse_events), "logoutOrders": {"logoutWins": 2, "createWins": 1},
    "result": "PASS",
}), flush=True)
print("B51_AUTH_PASS", flush=True)
db.close()
