ALTER TABLE `comments` ADD `author_name` text;--> statement-breakpoint
ALTER TABLE `issues` ADD `source_ref` text;--> statement-breakpoint
CREATE UNIQUE INDEX `issues_source_ref` ON `issues` (`source_ref`);