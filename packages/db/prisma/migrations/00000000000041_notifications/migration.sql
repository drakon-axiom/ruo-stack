CREATE TABLE email_template_override(type text PRIMARY KEY, subject text NOT NULL, body text NOT NULL, version integer NOT NULL DEFAULT 1, updated_at timestamp(3) NOT NULL DEFAULT now(), updated_by text NOT NULL);
CREATE TABLE notification_event(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), audit_id uuid NOT NULL UNIQUE REFERENCES audit_log(id), action text NOT NULL, target_type text, target_id text, created_at timestamp(3) NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamp(3) NOT NULL DEFAULT now(), last_error text);
CREATE INDEX notification_event_status_next_attempt_at_idx ON notification_event(status,next_attempt_at);
CREATE INDEX notification_event_created_at_id_idx ON notification_event(created_at,id);
CREATE TABLE admin_notification_read(event_id uuid NOT NULL REFERENCES notification_event(id), admin_id uuid NOT NULL REFERENCES admin_user(id), read_at timestamp(3) NOT NULL DEFAULT now(), PRIMARY KEY(event_id,admin_id));
CREATE TABLE email_delivery(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL UNIQUE, type text NOT NULL, recipient text NOT NULL, payload_cipher text NOT NULL, created_at timestamp(3) NOT NULL DEFAULT now(), expires_at timestamp(3) NOT NULL, first_attempt_at timestamp(3), next_attempt_at timestamp(3) NOT NULL DEFAULT now(), lease_until timestamp(3), status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, last_error text, sent_at timestamp(3));
CREATE INDEX email_delivery_status_next_attempt_at_idx ON email_delivery(status,next_attempt_at);
ALTER TABLE email_template_override ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_notification_read ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_delivery ENABLE ROW LEVEL SECURITY;
-- Durable event creation shares the business audit transaction. Historical signup
-- events are inbox-only and can never enter automatic email dispatch.
INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at,status)
SELECT id,action,target_type,target_id,created_at,'historical' FROM audit_log WHERE action IN ('brand.signup','admin.created');
CREATE FUNCTION enqueue_notification_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.action IN ('brand.signup','admin.created','admin.onboarded','role.granted','role.revoked','admin.suspended','admin.activated','brand.member_invited','brand.member_role_changed','brand.member_removed','brand.member_reactivated','brand.suspended','brand.activated','subscription.payment_failed','subscription.status_changed','wallet.deposit','wallet.manual_adjustment','order.created','store.order_imported','order.updated','order.shipped','order.cancelled','claim.opened','claim.resolved','store.writeback_failed','store.disconnected','order.traceability_exception') THEN
 INSERT INTO notification_event(audit_id,action,target_type,target_id,created_at) VALUES(NEW.id,NEW.action,NEW.target_type,NEW.target_id,NEW.created_at);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_audit AFTER INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION enqueue_notification_audit();
