-- Audit records are API-owned. Direct client access would disclose private
-- events and permit forged audit inserts to trigger email notifications.
CREATE POLICY audit_api_only ON audit_log AS RESTRICTIVE FOR ALL TO anon, authenticated
USING (false) WITH CHECK (false);
