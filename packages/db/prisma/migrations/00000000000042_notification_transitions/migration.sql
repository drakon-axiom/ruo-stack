CREATE OR REPLACE FUNCTION enqueue_notification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('brand.signup','admin.created','admin.onboarded','role.granted','role.revoked','admin.suspended','admin.activated','brand.member_invited','brand.member_role_changed','brand.member_removed','brand.member_reactivated','brand.suspended','brand.activated','subscription.payment_failed','notify.subscription_changed','notify.wallet_deposit','notify.wallet_adjusted','order.created','store.order_imported','order.updated','order.shipped','order.cancelled','claim.opened','claim.resolved','store.writeback_failed','store.disconnected','lots.shipment_exception') THEN
 INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at) VALUES(NEW.id,NEW.action,NEW.target_type,NEW.target_id,NEW.created_at);
 END IF;
 RETURN NEW;
END $$;

-- Authoritative financial transitions share their source transaction, including
-- webhook retries and manual updates; unchanged updates cannot resend.
CREATE FUNCTION notification_subscription_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
 INSERT INTO audit_log(id,actor_type,action,target_type,target_id,before,after,created_at)
 VALUES(gen_random_uuid(),'system','notify.subscription_changed','brand',NEW.brand_id::text,
 CASE WHEN TG_OP='UPDATE' THEN jsonb_build_object('status',OLD.status) ELSE '{}'::jsonb END,
 jsonb_build_object('status',NEW.status,'plan',NEW.plan),now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_subscription_transition AFTER INSERT OR UPDATE ON subscription_state FOR EACH ROW EXECUTE FUNCTION notification_subscription_transition();
CREATE FUNCTION notification_wallet_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.type IN ('deposit','manual_adjustment') THEN
 INSERT INTO audit_log(id,actor_type,action,target_type,target_id,after,created_at)
 VALUES(gen_random_uuid(),'system',CASE WHEN NEW.type='deposit' THEN 'notify.wallet_deposit' ELSE 'notify.wallet_adjusted' END,'brand',NEW.brand_id::text,jsonb_build_object('amount_cents',NEW.amount),now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_wallet_entry AFTER INSERT ON wallet_ledger FOR EACH ROW EXECUTE FUNCTION notification_wallet_entry();
