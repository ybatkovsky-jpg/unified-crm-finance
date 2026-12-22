"""Shared, test-only G4 harness guards/HTTP/read-only snapshot helpers.

No runtime code may import this module. All business mutations happen through
real HTTP API calls; SQL here is read-only verification/infrastructure only.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

import psycopg2
import requests

assert __debug__


class HarnessError(AssertionError):
    pass


class Harness:
    def __init__(self) -> None:
        env = os.environ
        self.dsn = env["OPS03G_G4_DSN"]
        u = urlsplit(self.dsn)
        assert u.scheme in ("postgres", "postgresql") and u.hostname == "127.0.0.1"
        assert u.path == "/unified_crm_g4_01a_verify" and not u.query and not u.fragment
        self.origin = env["OPS03G_G4_ORIGIN"]
        assert self.origin == "http://127.0.0.1:3173"
        self.sha = env["OPS03G_G4_SHA"]
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        assert head == self.sha, ("HEAD mismatch", head, self.sha)
        self.run_id = env.get("OPS03G_G4_RUN", uuid.uuid4().hex[:10])
        self.out = Path(env["OPS03G_G4_OUT"]).resolve() / (self.sha[:8] + "-" + self.run_id)
        self.out.mkdir(parents=True, exist_ok=False)
        self.db = psycopg2.connect(self.dsn)
        self.db.set_session(readonly=True, autocommit=True)
        assert self.rows("SELECT current_database()") == [("unified_crm_g4_01a_verify",)]
        self.report: dict = {
            "gate": "G4-01A standard order core flow",
            "candidateSha": self.sha,
            "runId": self.run_id,
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "status": "RUNNING",
            "checks": [],
            "data": {},
        }
        self.sessions: dict[str, requests.Session] = {}
        self.users: dict[str, dict] = {}
        self.save()

    def close(self) -> None:
        try:
            self.db.close()
        finally:
            for session in self.sessions.values():
                try:
                    session.close()
                except Exception:
                    pass
            self.report["finishedAt"] = datetime.now(timezone.utc).isoformat()
            self.save()

    def save(self) -> None:
        (self.out / "report.json").write_text(
            json.dumps(self.report, ensure_ascii=False, indent=2, default=str) + "\n",
            encoding="utf-8",
        )

    def rows(self, query: str, args=()):
        with self.db.cursor() as cur:
            cur.execute(query, args)
            return cur.fetchall()

    def scalar(self, query: str, args=()):
        return self.rows(query, args)[0][0]

    def one_dict(self, query: str, args=()):
        with self.db.cursor() as cur:
            cur.execute(query, args)
            desc = cur.description or []
            row = cur.fetchone()
            return dict(zip([d.name for d in desc], row)) if row is not None else None

    def dicts(self, query: str, args=()):
        with self.db.cursor() as cur:
            cur.execute(query, args)
            desc = cur.description or []
            names = [d.name for d in desc]
            return [dict(zip(names, row)) for row in cur.fetchall()]

    def login(self, prefix: str, expected_role: str) -> requests.Session:
        session = requests.Session()
        session.trust_env = False
        response = self.request(
            session,
            "POST",
            "/api/auth/login",
            {"email": os.environ[prefix + "_EMAIL"], "password": os.environ[prefix + "_PASSWORD"]},
            expected=200,
        )
        user = response.json()["user"]
        assert user["roleCodes"] == [expected_role], (prefix, user["roleCodes"])
        self.sessions[prefix] = session
        self.users[prefix] = user
        return session

    def request(self, session: requests.Session, method: str, path: str, body=None, expected=None, timeout=45):
        response = session.request(
            method,
            self.origin + path,
            json=body,
            headers={"Origin": self.origin},
            timeout=timeout,
            allow_redirects=False,
        )
        if expected is not None:
            assert response.status_code == expected, (
                method,
                path,
                "expected",
                expected,
                "got",
                response.status_code,
                response.text[:500],
            )
        return response

    def expect_error(self, response: requests.Response, status: int, label: str, forbidden=()):
        assert response.status_code == status, (label, status, response.status_code, response.text[:400])
        try:
            payload = response.json()
        except ValueError:
            payload = None
        assert payload and any(
            isinstance(payload.get(key), str) and payload[key].strip() for key in ("error", "message")
        ), (label, payload)
        for value in forbidden:
            if value:
                assert str(value) not in response.text, (label, "leaked protected value")
        return payload

    def get(self, session: requests.Session, path: str, expected=200):
        return self.request(session, "GET", path, expected=expected)

    def post(self, session: requests.Session, path: str, body=None, expected=201, timeout=45):
        return self.request(session, "POST", path, body, expected=expected, timeout=timeout)

    def patch(self, session: requests.Session, path: str, body=None, expected=200):
        return self.request(session, "PATCH", path, body, expected=expected)

    def put(self, session: requests.Session, path: str, body=None, expected=200):
        return self.request(session, "PUT", path, body, expected=expected)

    def phase(self, ident: str, name: str, ok: bool = True, detail=None, **evidence) -> None:
        record = {
            "id": ident,
            "name": name,
            "ok": bool(ok),
            "detail": detail,
            "evidence": evidence,
        }
        self.report["checks"].append(record)
        self.save()
        print(("PASS " if ok else "FAIL ") + ident + " " + name + ((" :: " + str(detail)[:500]) if detail else ""), flush=True)
        if not ok:
            raise HarnessError((ident, name, detail, evidence))

    def snapshot(self, tables=("Production", "ProductionStage", "ProductionHistory", "ProductionWorkflowOutbox",
                               "ProductionOperationIdempotency", "Project", "Contract", "Deal", "Transaction",
                               "ProjectPayment", "Invoice", "InvoiceItem", "PurchaseRequest", "WarehouseItem",
                               "WarehouseTransaction", "WarehouseReservation", "Delivery", "Installation",
                               "AcceptanceAct", "DesignerBonus", "AuditLog")):
        result = {}
        for table in tables:
            rows = self.rows('SELECT to_jsonb(t)::text FROM "' + table + '" t ORDER BY id')
            result[table] = rows
        return result

    @staticmethod
    def digest(obj) -> str:
        return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
