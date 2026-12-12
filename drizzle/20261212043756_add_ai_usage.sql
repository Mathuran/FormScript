CREATE TABLE `ai_usage` (
	`userId` text PRIMARY KEY NOT NULL,
	`spentMicroUsd` integer NOT NULL,
	`updatedAt` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
