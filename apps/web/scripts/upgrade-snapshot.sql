-- Stable subset of historical business rows plus table cardinalities.
BEGIN READ ONLY;
SELECT jsonb_build_object(
 'contact',(SELECT to_jsonb(c) FROM "Contact" c WHERE id='upgrade-ci-contact'),
 'deal',(SELECT to_jsonb(d) FROM "Deal" d WHERE id='upgrade-ci-deal'),
 'offer',(SELECT to_jsonb(o) FROM "CommercialOffer" o WHERE id='upgrade-ci-offer'),
 'project',(SELECT to_jsonb(p) FROM "Project" p WHERE id='upgrade-ci-project'),
 'transaction',(SELECT to_jsonb(t) FROM "Transaction" t WHERE id='upgrade-ci-tx'),
 'cashflow',(SELECT to_jsonb(c) FROM "CashFlowPayment" c WHERE id='upgrade-ci-cash'),
 'stock',(SELECT to_jsonb(w) FROM "WarehouseItem" w WHERE id='upgrade-ci-stock'),
 'task',(SELECT to_jsonb(t) FROM "Task" t WHERE id='upgrade-ci-task'),
 'notification',(SELECT to_jsonb(n) FROM "Notification" n WHERE id='upgrade-ci-notification'),
 'counts',jsonb_build_object('users',(SELECT count(*) FROM "User"),'roles',(SELECT count(*) FROM "Role"),'userRoles',(SELECT count(*) FROM "UserRole"),'contacts',(SELECT count(*) FROM "Contact"),'deals',(SELECT count(*) FROM "Deal"),'offers',(SELECT count(*) FROM "CommercialOffer"),'projects',(SELECT count(*) FROM "Project"),'transactions',(SELECT count(*) FROM "Transaction"),'cashflow',(SELECT count(*) FROM "CashFlowPayment"),'stock',(SELECT count(*) FROM "WarehouseItem"),'tasks',(SELECT count(*) FROM "Task"),'notifications',(SELECT count(*) FROM "Notification"),'audit',(SELECT count(*) FROM "AuditLog"))
);
ROLLBACK;
