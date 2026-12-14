-- MCP tokens are sessions the user creates and names in the app. Unlike device sessions their
-- expiry is fixed (chosen by the user, never slid forward by use) and they can't manage tokens.
ALTER TABLE sessions ADD COLUMN kind text NOT NULL DEFAULT 'device' CHECK (kind IN ('device', 'mcp'));
