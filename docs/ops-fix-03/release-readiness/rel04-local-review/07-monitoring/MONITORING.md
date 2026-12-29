# Monitoring — REL-04-LOCAL

- Local probe monitor-health.mjs polled HTTPS /api/health and observed UP; after the Next test server was stopped the probe logged DOWN status=502 and exited 0 (detection confirmed).
- Health payload: {status:"UP", services:{db:"OK"}, timestamp} — no secrets.
- Server log tail contains no role/password/private-key/session values (trusted-stand-result.json serverLogNoSecrets=true).
- Not closed locally / OPEN for REL-04-STAGING: external uptime monitoring, alert channels/owners, error/log aggregation, backup/alerts for TLS expiry, 5xx/40P01/P2028/outbox/disk/checkpoint dashboards.
