"""G2 CR08 HTTP mail integrity harness (disposable local DB/loopback only)."""
import hashlib
import json
import os
import smtplib
import subprocess
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage
from urllib.parse import urlsplit

import psycopg2
import requests
from psycopg2 import sql

assert __debug__
e = os.environ
dsn = e["OPS03G_MAIL_DSN"]
u = urlsplit(dsn)
assert u.hostname == "127.0.0.1" and u.path == "/unified_crm_03g_mail_verify" and not u.query and not u.fragment
origin = e["OPS03G_MAIL_ORIGIN"]
assert origin == "http://127.0.0.1:3173"
sha = e["OPS03G_MAIL_SHA"]
assert subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == sha
project = e["OPS03G_MAIL_PROJECT_ID"]
partner = e["OPS03E_PARTNER_ID"]
for name, value in {
    "PRODUCTION_MAIL_LOCAL_TEST": "1",
    "PRODUCTION_MAIL_SMTP_HOST": "127.0.0.1",
    "PRODUCTION_MAIL_IMAP_HOST": "127.0.0.1",
    "PRODUCTION_MAIL_SMTP_PORT": "2525",
    "PRODUCTION_MAIL_IMAP_PORT": "2993",
    "PRODUCTION_MAIL_ADDRESS": "factory@example.test",
    "PRODUCTION_MAIL_USER": "e4",
    "PRODUCTION_MAIL_PASSWORD": "e4-local-only",
}.items():
    assert e.get(name) == value, "Unsafe or missing loopback configuration: " + name

db = psycopg2.connect(dsn)
db.set_session(readonly=True, autocommit=True)


def rows(query, args=()):
    c = db.cursor()
    c.execute(query, args)
    result = c.fetchall()
    c.close()
    return result


assert rows("select current_database()") == [("unified_crm_03g_mail_verify",)]

SNAP_TABLES = (
    "Production",
    "ProductionStage",
    "ProductionHistory",
    "ProductionWorkflowOutbox",
    "ProductionMail",
    "ProductionMailAttachment",
    "ProductionCancellation",
)


def full_snapshot():
    return {
        table: rows(
            'SELECT to_jsonb(t)::text FROM "' + table + '" t ORDER BY '
            + ('"productionId"' if table == "ProductionCancellation" else "id")
        )
        for table in SNAP_TABLES
    }


def production_snapshot(pid):
    return {
        "Production": rows('SELECT to_jsonb(t)::text FROM "Production" t WHERE id=%s', (pid,)),
        "ProductionStage": rows('SELECT to_jsonb(t)::text FROM "ProductionStage" t WHERE "productionId"=%s ORDER BY id', (pid,)),
        "ProductionHistory": rows('SELECT to_jsonb(t)::text FROM "ProductionHistory" t WHERE "productionId"=%s ORDER BY id', (pid,)),
        "ProductionWorkflowOutbox": rows('SELECT to_jsonb(t)::text FROM "ProductionWorkflowOutbox" t WHERE "productionId"=%s ORDER BY id', (pid,)),
        "ProductionMail": rows('SELECT to_jsonb(t)::text FROM "ProductionMail" t WHERE "productionId"=%s ORDER BY id', (pid,)),
    }


def snapshot_digest(snapshot):
    return hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()[:16]


def request(session, method, path, body=None, expected=None):
    response = session.request(
        method, origin + path, json=body, headers={"Origin": origin}, timeout=30, allow_redirects=False
    )
    if expected is not None:
        assert response.status_code == expected, (method, path, expected, response.status_code, response.text[:300])
    return response


def assert_error(response, status, label):
    assert response.status_code == status, (label, status, response.status_code, response.text[:300])
    try:
        payload = response.json()
    except ValueError:
        payload = None
    assert payload and any(
        isinstance(payload.get(key), str) and payload[key].strip() for key in ("error", "message")
    ), (label, payload)
    return payload


def assert_no_leak(response, values, label):
    text = response.text
    for value in values:
        assert value not in text, (label, "response leaked protected value")


def login(prefix, expected_role):
    session = requests.Session()
    session.trust_env = False
    response = request(
        session,
        "POST",
        "/api/auth/login",
        {"email": e[prefix + "_EMAIL"], "password": e[prefix + "_PASSWORD"]},
        200,
    )
    user = response.json()["user"]
    assert set(user["roleCodes"]) == {expected_role}, (prefix, user["roleCodes"])
    return session


admin = login("ADMIN", "admin")
admin2 = login("ADMIN", "admin")
director = login("OPS03E_D", "director")
manager = login("OPS03E_M", "manager_designer")
manager_foreign = login("OPS03E_M2", "manager_designer")
technologist = login("OPS03E_T", "technologist")
supply = login("OPS03E_S", "supply")
storekeeper = login("OPS03E_W", "storekeeper")
installer = login("OPS03E_I", "installer")
accountant = login("OPS03E_B", "accountant")
anonymous = requests.Session()
anonymous.trust_env = False


def key():
    return str(uuid.uuid4())


def create_production(session, label, extra=None):
    body = {
        "title": label + "-" + key(),
        "idempotencyKey": key(),
        "type": "PLATE",
        "materialMode": "our_materials",
    }
    if extra:
        body.update(extra)
    response = request(session, "POST", "/api/projects/" + project + "/productions", body, 201)
    production = response.json()["data"]
    assert production["status"] == "planning" and len(production["ProductionStage"]) == 8
    return production


def mail_path(pid):
    return "/api/productions/" + pid + "/mail"


def sync(session, pid, expected=200):
    response = request(session, "POST", mail_path(pid), {"action": "sync"}, expected)
    if expected == 200:
        return response.json()["data"]
    return response


def seed_incoming():
    token = uuid.uuid4().hex
    message = EmailMessage()
    message["From"] = e["PRODUCTION_MAIL_ADDRESS"]
    message["To"] = e["PRODUCTION_MAIL_ADDRESS"]
    message["Subject"] = "CR08 uid " + token
    message["Message-ID"] = "<" + token + "@example.test>"
    message.set_content("CR08 loopback synthetic incoming body " + token)
    with smtplib.SMTP("127.0.0.1", 2525, timeout=10) as smtp:
        smtp.login(e["PRODUCTION_MAIL_USER"], e["PRODUCTION_MAIL_PASSWORD"])
        smtp.send_message(message)
    return "<reply-" + token + "@example.test>"


MAIL_FIELDS = "id,\"productionId\",direction,status,mailbox,uid,\"messageId\",subject,\"addressFrom\",\"addressTo\",body"


def mail_by_message_id(message_id):
    found = rows('SELECT ' + MAIL_FIELDS + ' FROM "ProductionMail" WHERE "messageId"=%s', (message_id,))
    assert len(found) == 1, (message_id, len(found))
    names = ["id", "productionId", "direction", "status", "mailbox", "uid", "messageId", "subject", "addressFrom", "addressTo", "body"]
    return dict(zip(names, found[0]))


def mail_by_id(mail_id):
    found = rows('SELECT ' + MAIL_FIELDS + ' FROM "ProductionMail" WHERE id=%s', (mail_id,))
    assert len(found) == 1, (mail_id, len(found))
    names = ["id", "productionId", "direction", "status", "mailbox", "uid", "messageId", "subject", "addressFrom", "addressTo", "body"]
    return dict(zip(names, found[0]))


def mail_history(mail_id, action=None):
    if action is None:
        return rows('SELECT "productionId",action,"changedFields" FROM "ProductionHistory" WHERE "entityId"=%s ORDER BY id', (mail_id,))
    return rows(
        'SELECT "productionId",action,"changedFields" FROM "ProductionHistory" WHERE "entityId"=%s AND action=%s ORDER BY id',
        (mail_id, action),
    )


def attachment_count(mail_id):
    return rows('SELECT count(*) FROM "ProductionMailAttachment" WHERE "mailId"=%s', (mail_id,))[0][0]


def seed_and_sync(session, pid):
    message_id = seed_incoming()
    data = sync(session, pid, 200)
    mail = mail_by_message_id(message_id)
    assert mail["productionId"] is None and mail["direction"] == "incoming" and mail["status"] == "received", mail
    assert mail["mailbox"] and mail["uid"], mail
    return mail, data


# MAIL-01: real loopback SMTP -> authorized HTTP sync -> UID dedup, sequential and concurrent.
uid_prod = create_production(admin, "CR08-UID")
uid_message_id = seed_incoming()
before_uid = full_snapshot()
first_sync = sync(admin, uid_prod["id"], 200)
assert first_sync.get("processed") == 1 and first_sync.get("linked") == 0, first_sync
uid_mail = mail_by_message_id(uid_message_id)
assert uid_mail["productionId"] is None and uid_mail["direction"] == "incoming"
assert rows('SELECT count(*) FROM "ProductionMail" WHERE mailbox=%s AND uid=%s', (uid_mail["mailbox"], uid_mail["uid"])) == [(1,)]
assert rows('SELECT count(*) FROM "ProductionMail" WHERE "messageId"=%s', (uid_message_id,)) == [(1,)]
assert attachment_count(uid_mail["id"]) == 1
assert len(mail_history(uid_mail["id"], "mail-receive")) == 1
uid_after_once = full_snapshot()
assert uid_after_once["ProductionWorkflowOutbox"] == before_uid["ProductionWorkflowOutbox"]
assert sync(admin, uid_prod["id"], 200) == {"processed": 0, "linked": 0}
assert full_snapshot() == uid_after_once
print("MAIL-01_UID_DEDUP_PASS", uid_mail["id"], uid_mail["uid"], flush=True)

uid_message2 = seed_incoming()
uid_gate = threading.Barrier(2)


def concurrent_sync(session):
    uid_gate.wait(timeout=10)
    return request(session, "POST", mail_path(uid_prod["id"]), {"action": "sync"}, None)


with ThreadPoolExecutor(max_workers=2) as pool:
    sync_results = list(pool.map(concurrent_sync, [admin, admin2]))
assert all(r.status_code == 200 for r in sync_results), [r.status_code for r in sync_results]
uid_mail2 = mail_by_message_id(uid_message2)
assert uid_mail2["productionId"] is None
assert rows('SELECT count(*) FROM "ProductionMail" WHERE mailbox=%s AND uid=%s', (uid_mail2["mailbox"], uid_mail2["uid"])) == [(1,)]
assert attachment_count(uid_mail2["id"]) == 1
assert len(mail_history(uid_mail2["id"], "mail-receive")) == 1
print("MAIL-01_CONCURRENT_UID_DEDUP_PASS", uid_mail2["id"], uid_mail2["uid"], flush=True)

# MAIL-02: repeated attach is idempotence guarded, rejects the stale second command without side effects.
attach_prod = create_production(admin, "CR08-ATTACH")
before_attach = full_snapshot()
first_attach = request(supply, "POST", mail_path(attach_prod["id"]), {"action": "attach", "mailId": uid_mail["id"]}, 200)
assert first_attach.json()["data"] == {"attached": True}
assert mail_by_id(uid_mail["id"])["productionId"] == attach_prod["id"]
assert len(mail_history(uid_mail["id"], "mail-attach")) == 1
assert mail_history(uid_mail["id"], "mail-attach")[0][0] == attach_prod["id"]
assert full_snapshot()["ProductionWorkflowOutbox"] == before_attach["ProductionWorkflowOutbox"]
after_first_attach = full_snapshot()
second_attach = request(supply, "POST", mail_path(attach_prod["id"]), {"action": "attach", "mailId": uid_mail["id"]}, None)
assert_error(second_attach, 409, "MAIL-02 repeated attach")
assert full_snapshot() == after_first_attach
assert len(mail_history(uid_mail["id"], "mail-attach")) == 1
assert attachment_count(uid_mail["id"]) == 1
print("MAIL-02_REPEATED_ATTACH_PASS", uid_mail["id"], flush=True)

# MAIL-03: two authorized sessions race to attach one incoming mail to two different open productions.
race_a = create_production(admin, "CR08-CONC-ATTACH-A")
race_b = create_production(admin, "CR08-CONC-ATTACH-B")
before_race_a = production_snapshot(race_a["id"])
before_race_b = production_snapshot(race_b["id"])
attach_gate = threading.Barrier(2)


def concurrent_attach(session, pid):
    attach_gate.wait(timeout=10)
    return request(session, "POST", mail_path(pid), {"action": "attach", "mailId": uid_mail2["id"]}, None)


with ThreadPoolExecutor(max_workers=2) as pool:
    future_a = pool.submit(concurrent_attach, supply, race_a["id"])
    future_b = pool.submit(concurrent_attach, director, race_b["id"])
    attach_a = future_a.result()
    attach_b = future_b.result()
attach_statuses = sorted([attach_a.status_code, attach_b.status_code])
assert attach_statuses == [200, 409], (attach_statuses, attach_a.text[:200], attach_b.text[:200])
attach_winner = race_a["id"] if attach_a.status_code == 200 else race_b["id"]
attach_loser = race_b["id"] if attach_a.status_code == 200 else race_a["id"]
assert mail_by_id(uid_mail2["id"])["productionId"] == attach_winner
attach_history = mail_history(uid_mail2["id"], "mail-attach")
assert len(attach_history) == 1 and attach_history[0][0] == attach_winner, attach_history
assert attachment_count(uid_mail2["id"]) == 1
assert production_snapshot(attach_loser) == (before_race_a if attach_loser == race_a["id"] else before_race_b)
print("MAIL-03_CONCURRENT_ATTACH_PASS", attach_statuses, attach_winner, flush=True)

# MAIL-04: attach vs actual DELETE of an eligible draft production. There is no HTTP unassign/delete-mail action.
race_mail, _ = seed_and_sync(admin, uid_prod["id"])
delete_draft = create_production(admin, "CR08-ATTACH-DELETE-RACE")
delete_gate = threading.Barrier(2)


def race_attach_for_delete():
    delete_gate.wait(timeout=10)
    return request(supply, "POST", mail_path(delete_draft["id"]), {"action": "attach", "mailId": race_mail["id"]}, None)


def race_delete_draft():
    delete_gate.wait(timeout=10)
    return request(admin, "DELETE", "/api/productions/" + delete_draft["id"], None, None)


race_attachment_before = attachment_count(race_mail["id"])
with ThreadPoolExecutor(max_workers=2) as pool:
    delete_attach_future = pool.submit(race_attach_for_delete)
    delete_future = pool.submit(race_delete_draft)
    delete_attach_response = delete_attach_future.result()
    delete_response = delete_future.result()
delete_outcome = (delete_attach_response.status_code, delete_response.status_code)
assert delete_outcome in [(200, 409), (404, 200)], (delete_outcome, delete_attach_response.text[:200], delete_response.text[:200])
deleted = rows('SELECT "deletedAt" IS NOT NULL FROM "Production" WHERE id=%s', (delete_draft["id"],))[0][0]
linked_pid = mail_by_id(race_mail["id"])["productionId"]
if delete_attach_response.status_code == 200:
    assert delete_response.status_code == 409 and linked_pid == delete_draft["id"] and not deleted
else:
    assert delete_response.status_code == 200 and linked_pid is None and deleted
assert rows(
    'SELECT m.id FROM "ProductionMail" m LEFT JOIN "Production" p ON p.id=m."productionId" '
    'WHERE m."productionId" IS NOT NULL AND p.id IS NULL'
) == []
assert rows('SELECT m.id FROM "ProductionMail" m JOIN "Production" p ON p.id=m."productionId" WHERE p."deletedAt" IS NOT NULL') == []
assert rows('SELECT a.id FROM "ProductionMailAttachment" a LEFT JOIN "ProductionMail" m ON m.id=a."mailId" WHERE m.id IS NULL') == []
assert attachment_count(race_mail["id"]) == race_attachment_before
assert len(mail_history(race_mail["id"], "mail-attach")) == (1 if linked_pid else 0)
assert rows('SELECT count(*) FROM "ProductionHistory" WHERE "productionId"=%s AND action=%s', (delete_draft["id"], "delete")) == [(1 if deleted else 0,)]
print("MAIL-04_ATTACH_DELETE_RACE_PASS", delete_outcome, "deleted=" + str(deleted).lower(), flush=True)

# MAIL-05: scoped ProductionHistory constraint makes the real attach transaction fail and roll back.
rollback_mail, _ = seed_and_sync(admin, uid_prod["id"])
rollback_prod = create_production(admin, "CR08-INJECTED-ROLLBACK")
before_injected = full_snapshot()
probe_name = "cr08_mail_probe_" + uuid.uuid4().hex
writer = psycopg2.connect(dsn)
writer.autocommit = True
try:
    with writer.cursor() as c:
        c.execute(
            sql.SQL('ALTER TABLE "ProductionHistory" ADD CONSTRAINT {} CHECK ("productionId" IS DISTINCT FROM %s) NOT VALID').format(
                sql.Identifier(probe_name)
            ),
            (rollback_prod["id"],),
        )
        c.execute("SELECT count(*) FROM pg_constraint WHERE conname=%s", (probe_name,))
        assert c.fetchone() == (1,)
    failed_attach = request(
        supply, "POST", mail_path(rollback_prod["id"]), {"action": "attach", "mailId": rollback_mail["id"]}, None
    )
    assert_error(failed_attach, 500, "MAIL-05 injected history constraint")
    assert full_snapshot() == before_injected, "failed mail attach left partial state"
    assert mail_by_id(rollback_mail["id"])["productionId"] is None
    assert len(mail_history(rollback_mail["id"], "mail-attach")) == 0
finally:
    with writer.cursor() as c:
        c.execute(sql.SQL('ALTER TABLE "ProductionHistory" DROP CONSTRAINT IF EXISTS {}').format(sql.Identifier(probe_name)))
    writer.close()
assert rows("SELECT count(*) FROM pg_constraint WHERE conname=%s", (probe_name,)) == [(0,)]
retry_attach = request(supply, "POST", mail_path(rollback_prod["id"]), {"action": "attach", "mailId": rollback_mail["id"]}, 200)
assert retry_attach.json()["data"] == {"attached": True}
assert mail_by_id(rollback_mail["id"])["productionId"] == rollback_prod["id"]
assert len(mail_history(rollback_mail["id"], "mail-attach")) == 1
print("MAIL-05_INJECTED_FAILURE_ROLLBACK_PASS", flush=True)

# MAIL-06: actual role sessions, no leak on denials, positive controls for allowed roles.
rbac_prod = create_production(admin, "CR08-RBAC", extra={"partnerId": partner})
rbac_mail, _ = seed_and_sync(admin, uid_prod["id"])
rbac_attachment = rows('SELECT id FROM "ProductionMailAttachment" WHERE "mailId"=%s', (rbac_mail["id"],))[0][0]
rbac_mail_path = mail_path(rbac_prod["id"])
before_denied = full_snapshot()
denied_sessions = [
    ("manager-owner", manager),
    ("manager-foreign", manager_foreign),
    ("technologist", technologist),
    ("installer", installer),
    ("storekeeper", storekeeper),
    ("accountant", accountant),
]
denied_view_sessions = [
    ("manager-foreign", manager_foreign),
    ("installer", installer),
    ("storekeeper", storekeeper),
    ("accountant", accountant),
]
denied_bodies = [
    ("send", {"action": "send", "requestId": key(), "note": "CR08 denied"}),
    ("sync", {"action": "sync"}),
    ("attach", {"action": "attach", "mailId": rbac_mail["id"]}),
    ("confirm-date", {"action": "confirm-date", "date": "2030-12-31"}),
]
for label, session in denied_sessions:
    for action, body in denied_bodies:
        response = request(session, "POST", rbac_mail_path, body, None)
        assert_error(response, 403, "MAIL-06 " + label + " " + action)
assert full_snapshot() == before_denied, "denied RBAC mutation changed state"

assert_error(request(anonymous, "GET", rbac_mail_path, None, None), 401, "anonymous GET mail")
for action, body in denied_bodies:
    assert_error(request(anonymous, "POST", rbac_mail_path, body, None), 401, "anonymous " + action)
assert_error(
    request(anonymous, "GET", "/api/productions/mail/attachments/" + rbac_attachment, None, None),
    401,
    "anonymous GET attachment",
)
assert_error(
    request(admin, "GET", "/api/productions/mail/attachments/" + rbac_attachment, None, None),
    404,
    "unassigned attachment read",
)

attach_rbac = request(supply, "POST", rbac_mail_path, {"action": "attach", "mailId": rbac_mail["id"]}, 200)
assert attach_rbac.json()["data"] == {"attached": True}
rbac_mail_after = mail_by_id(rbac_mail["id"])
leak_values = [rbac_mail_after["subject"], rbac_mail_after["body"], "E4 loopback attachment"]
for label, session in [
    ("admin", admin),
    ("director", director),
    ("supply", supply),
    ("technologist", technologist),
    ("manager-owner", manager),
]:
    response = request(session, "GET", rbac_mail_path, None, 200)
    payload = response.json()["data"]
    assert isinstance(payload["messages"], list) and any(item["id"] == rbac_mail["id"] for item in payload["messages"])
    assert isinstance(payload["unmatched"], list)
    if session is manager:
        assert payload["unmatched"] == [], "manager must not receive unmatched global mail"
for label, session in denied_view_sessions:
    response = request(session, "GET", rbac_mail_path, None, None)
    assert_error(response, 404, "MAIL-06 " + label + " GET mail")
    assert_no_leak(response, leak_values, "MAIL-06 " + label + " GET mail")
    assert "messages" not in response.text and "unmatched" not in response.text

attachment_path = "/api/productions/mail/attachments/" + rbac_attachment
expected_attachment = bytes(rows('SELECT content FROM "ProductionMailAttachment" WHERE id=%s', (rbac_attachment,))[0][0])
assert expected_attachment == b"E4 loopback attachment"
for label, session in [
    ("admin", admin),
    ("director", director),
    ("supply", supply),
    ("technologist", technologist),
    ("manager-owner", manager),
]:
    response = request(session, "GET", attachment_path, None, 200)
    assert response.content == expected_attachment
for label, session in denied_view_sessions:
    response = request(session, "GET", attachment_path, None, None)
    assert_error(response, 404, "MAIL-06 " + label + " GET attachment")
    assert response.content != expected_attachment and expected_attachment not in response.content
    assert_no_leak(response, leak_values, "MAIL-06 " + label + " GET attachment")

assert sync(supply, rbac_prod["id"], 200) == {"processed": 0, "linked": 0}
confirmed = request(supply, "POST", rbac_mail_path, {"action": "confirm-date", "date": "2030-12-31"}, 200)
assert confirmed.json()["data"] == {"confirmed": True}
assert rows(
    'SELECT to_char("plannedEndDate",\'YYYY-MM-DD\'),"partnerConfirmedAt" IS NOT NULL FROM "Production" WHERE id=%s',
    (rbac_prod["id"],),
) == [("2030-12-31", True)]

send_prod = create_production(admin, "CR08-SEND", extra={"partnerId": partner})
request_id = key()
sent = request(supply, "POST", mail_path(send_prod["id"]), {"action": "send", "requestId": request_id, "note": "CR08 loopback"}, 201)
assert sent.json()["data"]["id"] == request_id and sent.json()["data"]["status"] == "sent"
outgoing = mail_by_id(request_id)
assert outgoing["productionId"] == send_prod["id"] and outgoing["direction"] == "outgoing" and outgoing["status"] == "sent"
assert outgoing["messageId"] == "<" + request_id + "@example.test>"
assert len(mail_history(request_id, "mail-send")) == 1 and len(mail_history(request_id, "mail-result")) == 1
before_send_retry = full_snapshot()
retried = request(supply, "POST", mail_path(send_prod["id"]), {"action": "send", "requestId": request_id, "note": "CR08 loopback"}, 200)
assert retried.json()["data"]["id"] == request_id
assert full_snapshot() == before_send_retry, "outgoing send replay changed state"
auto_sync = sync(supply, send_prod["id"], 200)
assert auto_sync.get("processed") == 1 and auto_sync.get("linked") == 1, auto_sync
reply = mail_by_message_id("<reply-" + request_id + "@example.test>")
assert reply["productionId"] == send_prod["id"] and reply["direction"] == "incoming"
assert len(mail_history(reply["id"], "mail-receive")) == 1
print("MAIL-06_RBAC_NO_LEAK_PASS", flush=True)

# MAIL-07: current terminal contract. Mutations denied by editable guard; sync remains global and stores unmatched.
cancelled_prod = create_production(admin, "CR08-CANCELLED", extra={"partnerId": partner})
cancel_response = request(
    admin,
    "POST",
    "/api/productions/" + cancelled_prod["id"] + "/cancel",
    {"reason": "CR08 terminal synthetic", "idempotencyKey": key()},
    200,
)
assert cancel_response.json()["status"] == "cancelled"

completed_prod = create_production(
    admin, "CR08-COMPLETED", extra={"partnerId": partner, "materialMode": "partner_materials"}
)
request(admin, "PATCH", "/api/productions/" + completed_prod["id"], {"partnerMaterialsConfirmed": True}, 200)
request(admin, "PATCH", "/api/productions/" + completed_prod["id"], {"status": "active"}, 200)
stages = {stage["code"]: stage["id"] for stage in completed_prod["ProductionStage"]}
for code in ["ZAKAZ_MATERIALOV", "POSTUPLENIE", "RASKROY", "POLIROVKA", "KONTROL_KACHESTVA", "UPAKOVKA"]:
    stage_path = "/api/stages/" + stages[code]
    request(admin, "PATCH", stage_path, {"status": "active"}, 200)
    request(admin, "PATCH", stage_path, {"status": "completed"}, 200)
completed_done = request(admin, "PATCH", "/api/productions/" + completed_prod["id"], {"status": "completed"}, 200).json()["data"]
assert completed_done["status"] == "completed" and completed_done["progress"] == 100 and completed_done["actualEndDate"]

terminal_mail, _ = seed_and_sync(admin, uid_prod["id"])
for pid in (completed_prod["id"], cancelled_prod["id"]):
    current = request(admin, "GET", mail_path(pid), None, 200).json()["data"]
    assert isinstance(current["messages"], list) and isinstance(current["unmatched"], list)
    before_terminal = full_snapshot()
    assert_error(
        request(admin, "POST", mail_path(pid), {"action": "send", "requestId": key(), "note": "CR08 terminal"}, None),
        409,
        "MAIL-07 terminal send",
    )
    assert_error(
        request(admin, "POST", mail_path(pid), {"action": "attach", "mailId": terminal_mail["id"]}, None),
        409,
        "MAIL-07 terminal attach",
    )
    assert_error(
        request(admin, "POST", mail_path(pid), {"action": "confirm-date", "date": "2030-12-31"}, None),
        409,
        "MAIL-07 terminal confirm-date",
    )
    assert full_snapshot() == before_terminal, "terminal mutation changed state"
    assert request(admin, "GET", mail_path(pid), None, 200).status_code == 200
assert mail_by_id(terminal_mail["id"])["productionId"] is None

for pid in (completed_prod["id"], cancelled_prod["id"]):
    terminal_message_id = seed_incoming()
    terminal_sync = sync(admin, pid, 200)
    assert terminal_sync.get("processed") == 1 and terminal_sync.get("linked") == 0, terminal_sync
    terminal_incoming = mail_by_message_id(terminal_message_id)
    assert terminal_incoming["productionId"] is None and terminal_incoming["direction"] == "incoming"
    assert len(mail_history(terminal_incoming["id"], "mail-receive")) == 1
    assert rows('SELECT count(*) FROM "ProductionMail" WHERE "productionId"=%s', (pid,)) == [(0,)]
    assert request(admin, "GET", mail_path(pid), None, 200).status_code == 200
print("MAIL-07_TERMINAL_RESTRICTIONS_PASS", flush=True)

print(
    json.dumps(
        {
            "result": "PASS",
            "cr": ["CR08"],
            "mail": ["MAIL-01", "MAIL-02", "MAIL-03", "MAIL-04", "MAIL-05", "MAIL-06", "MAIL-07"],
            "sha": sha,
            "uidDedup": True,
            "concurrentUidDedup": True,
            "concurrentAttach": attach_statuses,
            "attachDeleteRace": list(delete_outcome),
            "snapshots": snapshot_digest(full_snapshot()),
        }
    ),
    flush=True,
)
db.close()
