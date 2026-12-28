BEGIN;

CREATE TABLE "AcceptanceActSequence" (
    "projectId" TEXT PRIMARY KEY,
    "lastNumber" INTEGER NOT NULL,
    CONSTRAINT "AcceptanceActSequence_positive"
        CHECK ("lastNumber" >= 0),
    CONSTRAINT "AcceptanceActSequence_projectId_fkey"
        FOREIGN KEY ("projectId")
        REFERENCES "Project"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "AcceptanceActSequence"
    ("projectId", "lastNumber")
SELECT "projectId", MAX("number")
FROM "AcceptanceAct"
GROUP BY "projectId";

CREATE TABLE "AcceptanceActCreation" (
    "projectId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "actId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL
        DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("projectId", "requestKey"),
    UNIQUE ("actId"),

    CONSTRAINT "AcceptanceActCreation_projectId_fkey"
        FOREIGN KEY ("projectId")
        REFERENCES "Project"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

COMMIT;
