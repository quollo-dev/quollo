CREATE TABLE `change_log` (
	`version` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`op` text NOT NULL,
	`row` text NOT NULL,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `comments` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`issue_id` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `comments_id_unique` ON `comments` (`id`);--> statement-breakpoint
CREATE INDEX `comments_issue` ON `comments` (`issue_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `issue_labels` (
	`issue_id` text NOT NULL,
	`label_id` text NOT NULL,
	PRIMARY KEY(`issue_id`, `label_id`)
);
--> statement-breakpoint
CREATE INDEX `issue_labels_label` ON `issue_labels` (`label_id`);--> statement-breakpoint
CREATE TABLE `issue_relations` (
	`from_id` text NOT NULL,
	`to_id` text NOT NULL,
	`type` text NOT NULL,
	PRIMARY KEY(`from_id`, `to_id`, `type`)
);
--> statement-breakpoint
CREATE INDEX `issue_relations_to` ON `issue_relations` (`to_id`);--> statement-breakpoint
CREATE TABLE `issues` (
	`seq` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`assignee_id` text,
	`parent_id` text,
	`due_date` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assignee_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `issues_id_unique` ON `issues` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `issues_project_number` ON `issues` (`project_id`,`number`);--> statement-breakpoint
CREATE INDEX `issues_parent` ON `issues` (`parent_id`);--> statement-breakpoint
CREATE INDEX `issues_updated` ON `issues` (`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `issues_assignee` ON `issues` (`assignee_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `issues_project_updated` ON `issues` (`project_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `issues_status_updated` ON `issues` (`status`,`updated_at`,`id`);--> statement-breakpoint
CREATE TABLE `labels` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `labels_name` ON `labels` (lower("name"));--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`avatar_url` text
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`issue_id` text,
	`actor_id` text,
	`read_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `notifications_user` ON `notifications` (`user_id`,`read_at`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`backlog_enabled` integer DEFAULT true NOT NULL,
	`next_number` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_key_unique` ON `projects` (`key`);
--> statement-breakpoint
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
