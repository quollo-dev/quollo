-- Full-text search over issue titles and descriptions (external-content FTS5 table kept in sync by triggers).
-- Keyed by issues.seq, a declared INTEGER PRIMARY KEY, because VACUUM may renumber an implicit rowid.
-- prefix='2 3' indexes 2- and 3-character prefixes, so the search-as-you-type `"wo"*` is an index lookup.
CREATE VIRTUAL TABLE issues_fts USING fts5(title, description, content='issues', content_rowid='seq', prefix='2 3', tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER issues_fts_ai AFTER INSERT ON issues BEGIN
  INSERT INTO issues_fts(rowid, title, description) VALUES (new.seq, new.title, new.description);
END;
--> statement-breakpoint
CREATE TRIGGER issues_fts_ad AFTER DELETE ON issues BEGIN
  INSERT INTO issues_fts(issues_fts, rowid, title, description) VALUES ('delete', old.seq, old.title, old.description);
END;
--> statement-breakpoint
CREATE TRIGGER issues_fts_au AFTER UPDATE OF title, description ON issues BEGIN
  INSERT INTO issues_fts(issues_fts, rowid, title, description) VALUES ('delete', old.seq, old.title, old.description);
  INSERT INTO issues_fts(rowid, title, description) VALUES (new.seq, new.title, new.description);
END;
