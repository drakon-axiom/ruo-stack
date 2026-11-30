CREATE OR REPLACE FUNCTION enqueue_notification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('brand.signup','admin.created','admin.onboarded','role.granted','role.revoked','admin.suspended','admin.activated','brand.member_invited','brand.member_role_changed','brand.member_removed','brand.member_reactivated','brand.suspended','brand.activated','subscription.payment_failed','notify.subscription_changed','notify.wallet_deposit','notify.wallet_adjusted','notify.order_created','notify.store_order_imported','notify.order_updated','notify.order_shipped','notify.order_cancelled','notify.claim_opened','notify.claim_resolved','notify.store_writeback_failed','notify.store_connection_failed','lots.shipment_exception') THEN
 INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at) VALUES(NEW.id,NEW.action,NEW.target_type,NEW.target_id,NEW.created_at);
 END IF;
 RETURN NEW;
END $$;


CREATE FUNCTION notification_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous jsonb := '{}'; event_action text;
BEGIN
 IF TG_OP='UPDATE' THEN previous:=jsonb_build_object('blocker',OLD.blocker,'status',OLD.status); END IF;
 IF TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('shipped','cancelled') THEN
  event_action:=CASE WHEN NEW.status='shipped' THEN 'notify.order_shipped' ELSE 'notify.order_cancelled' END;
  INSERT INTO audit_log(id,actor_type,action,target_type,target_id,before,after,created_at)
  VALUES(gen_random_uuid(),'system',event_action,'order',NEW.id::text,previous,jsonb_build_object('status',NEW.status,'tracking_number',NEW.tracking_number),now());
 END IF;
 IF NEW.blocker<>'none' AND (TG_OP='INSERT' OR NEW.blocker IS DISTINCT FROM OLD.blocker) THEN
  INSERT INTO audit_log(id,actor_type,action,target_type,target_id,before,after,created_at)
  VALUES(gen_random_uuid(),'system','notify.order_updated','order',NEW.id::text,previous,jsonb_build_object('blocker',NEW.blocker),now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_order_transition AFTER INSERT OR UPDATE ON "order" FOR EACH ROW EXECUTE FUNCTION notification_order_transition();
CREATE FUNCTION notification_claim_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR (NEW.resolution IS NOT NULL AND OLD.resolution IS DISTINCT FROM NEW.resolution) THEN
  INSERT INTO audit_log(id,actor_type,action,target_type,target_id,after,created_at)
  VALUES(gen_random_uuid(),'system',CASE WHEN TG_OP='INSERT' THEN 'notify.claim_opened' ELSE 'notify.claim_resolved' END,'claim',NEW.id::text,jsonb_build_object('resolution',NEW.resolution,'amount_cents',NEW.amount_cents),now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_claim_transition AFTER INSERT OR UPDATE ON claim FOR EACH ROW EXECUTE FUNCTION notification_claim_transition();
CREATE FUNCTION notification_store_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='error' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
  INSERT INTO audit_log(id,actor_type,action,target_type,target_id,after,created_at)
  VALUES(gen_random_uuid(),'system','notify.store_connection_failed','brand',NEW.brand_id::text,'{}',now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_store_transition AFTER INSERT OR UPDATE ON brand_store_connection FOR EACH ROW EXECUTE FUNCTION notification_store_transition();
CREATE FUNCTION notification_writeback_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='failed' AND OLD.status IS DISTINCT FROM NEW.status THEN
  INSERT INTO audit_log(id,actor_type,action,target_type,target_id,after,created_at)
  VALUES(gen_random_uuid(),'system','notify.store_writeback_failed',CASE WHEN NEW.kind='shipment' THEN 'order' ELSE 'catalog_product' END,NEW.target_id::text,'{}',now());
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_writeback_transition AFTER UPDATE ON coa_writeback_job FOR EACH ROW EXECUTE FUNCTION notification_writeback_transition();
