ALTER TABLE `cad_models` ADD `visibility` text DEFAULT 'private' NOT NULL;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `shareSlug` text;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `forkedFromId` text;--> statement-breakpoint
ALTER TABLE `cad_models` ADD `thumbnailVersion` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `cad_models_shareSlug_unique` ON `cad_models` (`shareSlug`);--> statement-breakpoint
CREATE INDEX `cad_models_visibility_updatedAt_idx` ON `cad_models` (`visibility`,`updatedAt`);--> statement-breakpoint
CREATE INDEX `cad_models_forkedFromId_idx` ON `cad_models` (`forkedFromId`);