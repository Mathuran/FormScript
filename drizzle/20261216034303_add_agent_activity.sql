CREATE TABLE `agent_activity` (
	`userId` text NOT NULL,
	`clientId` text NOT NULL,
	`lastUsedAt` integer NOT NULL,
	PRIMARY KEY(`userId`, `clientId`),
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
