ALTER TABLE "OrgProjectSubtask" ADD CONSTRAINT "OrgProjectSubtask_no_self" CHECK ("parentId" <> "childId");
