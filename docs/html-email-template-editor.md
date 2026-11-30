# HTML email template editor

Admin portal → Notifications → Templates. Select a customer, backend/admin, or shared template. Edit the subject and HTML source, copy placeholders, then Preview to inspect sample data in formatted or plain text mode. Desktop and Mobile controls change the preview width. Save template persists the override; Restore original clears it.

Existing plain-text templates continue sending unchanged until an HTML override is saved. The editor initially converts them to editable HTML with preserved line breaks. Saving generates a plain-text alternative from the HTML. Previously queued messages retain their original content. Existing version checks prevent overwriting concurrent edits.

Use inline CSS: style blocks and active markup are removed. This keeps styling bounded and suitable for email; pasted templates with style blocks require moving those styles inline. Placeholders belong in text, except the complete link destination `href="{{action_url}}"`. Authentication templates require a readable action link. HTML source is limited to 100,000 characters; rendered HTML has a separate 500,000-character safety bound.

Preview uses sample data and a sandboxed frame. Links cannot navigate and scripts cannot run. HTTPS images are permitted so logos render; opening preview therefore contacts the configured image hosts. Real delivery links remain usable.

Migration 46 adds nullable html_body. A verified private database archive was created before production migration. Verification covers sanitization, link validation, legacy line breaks, expanded URLs, persistence/reset/versioning, UI controls, and browser sandbox behavior.
