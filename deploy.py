#!/usr/bin/env python3
"""Retired unsafe legacy SSH deployment entry point.

Use a separately approved release procedure with verified package access,
backups, reviewed migrations, health checks and rollback. This entry point
deliberately performs no network, server or database operations.
"""
if __name__ == "__main__":
    raise SystemExit("Legacy deploy disabled. Follow the approved deployment runbook.")
