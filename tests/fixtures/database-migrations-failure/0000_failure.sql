CREATE TABLE "db01_failed_migration_probe" (id integer NOT NULL);
--> statement-breakpoint
SELECT 1 / 0;
