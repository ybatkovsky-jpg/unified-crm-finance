-- OPS-FIX-03B.1: fencing token for outbox consumers after lease expiry.
ALTER TABLE "ProductionWorkflowOutbox" ADD COLUMN "leaseToken" TEXT;
