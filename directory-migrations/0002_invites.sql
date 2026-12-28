-- Invite links: anyone signed in who opens one before it expires can join with its role.
CREATE TABLE invites (
  token TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('readonly', 'user', 'admin')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX invites_workspace ON invites (workspace_id);
