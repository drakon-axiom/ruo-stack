BEGIN;
LOCK TABLE audit_log IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION enqueue_notification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('brand.signup','admin.created','admin.onboarded','role.granted','role.revoked','admin.suspended','admin.activated','brand.member_invited','brand.member_role_changed','brand.member_removed','brand.member_reactivated','brand.suspended','brand.activated','subscription.payment_failed','notify.subscription_changed','notify.wallet_deposit','notify.wallet_adjusted','notify.order_created','notify.store_order_imported','notify.order_updated','notify.order_shipped','notify.order_cancelled','notify.claim_opened','notify.claim_resolved','notify.store_writeback_failed','notify.store_connection_failed','lots.shipment_exception','inventory.attention','inventory.recovered','inventory.order_waiting') THEN
 INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at,status) VALUES(NEW.id,NEW.action,NEW.target_type,NEW.target_id,NEW.created_at,
 CASE WHEN NEW.action='notify.subscription_changed' AND NOT (
 COALESCE(NEW.after->>'status','') IN ('past_due','expired') OR
 (NEW.after->>'status'='active' AND COALESCE(NEW.before->>'status','') IN ('past_due','expired'))
 ) THEN 'ignored' ELSE 'pending' END);
 END IF;
 RETURN NEW;
END $$;

COMMIT;
