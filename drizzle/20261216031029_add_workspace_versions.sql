CREATE TABLE `model_files` (
	`modelId` text NOT NULL,
	`path` text NOT NULL,
	`content` text NOT NULL,
	`updatedAt` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`modelId`, `path`),
	FOREIGN KEY (`modelId`) REFERENCES `cad_models`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `model_versions` (
	`modelId` text NOT NULL,
	`number` integer NOT NULL,
	`filesJson` text NOT NULL,
	`entryFile` text NOT NULL,
	`message` text DEFAULT '' NOT NULL,
	`authorKind` text NOT NULL,
	`authorLabel` text NOT NULL,
	`checkStatus` text,
	`checkJson` text,
	`createdAt` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`modelId`, `number`),
	FOREIGN KEY (`modelId`) REFERENCES `cad_models`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `cad_models` ADD `language` text DEFAULT 'openscad' NOT NULL;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `entryFile` text DEFAULT 'main.scad' NOT NULL;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `headVersion` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Every existing model becomes a one-file workspace whose first version is what was saved.
INSERT INTO `model_files` (`modelId`, `path`, `content`)
SELECT `id`, 'main.scad', `scadCode` FROM `cad_models`;--> statement-breakpoint
INSERT INTO `model_versions` (`modelId`, `number`, `filesJson`, `entryFile`, `message`, `authorKind`, `authorLabel`, `createdAt`)
SELECT `id`, 1, json_object('main.scad', `scadCode`), 'main.scad', 'Saved before versions existed', 'person', 'Studio', `updatedAt` FROM `cad_models`;--> statement-breakpoint
UPDATE `cad_models` SET `headVersion` = 1;
