-- Null preserves existing plain-text templates and the legacy rendering path.
ALTER TABLE email_template_override ADD COLUMN html_body text;
