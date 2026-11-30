BEGIN;
LOCK TABLE audit_log IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION enqueue_notification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('brand.signup','admin.created','admin.onboarded','role.granted','role.revoked','admin.suspended','admin.activated','brand.member_invited','brand.member_role_changed','brand.member_removed','brand.member_reactivated','brand.suspended','brand.activated','subscription.payment_failed','notify.subscription_changed','notify.wallet_deposit','notify.wallet_adjusted','notify.order_created','notify.store_order_imported','notify.order_updated','notify.order_shipped','notify.order_cancelled','notify.claim_opened','notify.claim_resolved','notify.store_writeback_failed','notify.store_connection_failed','lots.shipment_exception') THEN
 INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at,status) VALUES(NEW.id,NEW.action,NEW.target_type,NEW.target_id,NEW.created_at,
 CASE WHEN NEW.action='notify.subscription_changed' AND NOT (
 COALESCE(NEW.after->>'status','') IN ('past_due','expired') OR
 (NEW.after->>'status'='active' AND COALESCE(NEW.before->>'status','') IN ('past_due','expired'))
 ) THEN 'ignored' ELSE 'pending' END);
 END IF;
 RETURN NEW;
END $$;

-- Reconcile any audit insert between the initial backfill and trigger install.
-- The migration's original start time remains the email cutover boundary.
INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at,status)
SELECT a.id,a.action,a.target_type,a.target_id,a.created_at,
CASE WHEN a.created_at < (SELECT started_at FROM _prisma_migrations WHERE migration_name='00000000000041_notifications' LIMIT 1) THEN 'historical' ELSE 'pending' END
FROM audit_log a
WHERE a.action IN ('brand.signup','admin.created')
AND NOT EXISTS(SELECT 1 FROM notification_event e WHERE e.audit_id=a.id)
ON CONFLICT(audit_id) DO NOTHING;
UPDATE notification_event e SET status='ignored'
FROM audit_log a WHERE e.audit_id=a.id AND e.action='notify.subscription_changed' AND e.status='pending'
AND NOT (COALESCE(a.after->>'status','') IN ('past_due','expired') OR (a.after->>'status'='active' AND COALESCE(a.before->>'status','') IN ('past_due','expired')));
COMMIT;
