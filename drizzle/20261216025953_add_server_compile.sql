CREATE TABLE `compute_usage` (
	`userId` text NOT NULL,
	`month` text NOT NULL,
	`spentMicroUsd` integer NOT NULL,
	`updatedAt` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`userId`, `month`),
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `cad_models` ADD `checkStatus` text;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `checkJson` text;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `checkedAt` integer;