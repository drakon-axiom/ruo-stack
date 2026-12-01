ALTER TABLE coa_save_upload ADD COLUMN cleanup_attempts INTEGER NOT NULL DEFAULT 0, ADD COLUMN next_cleanup_at TIMESTAMP(3);
