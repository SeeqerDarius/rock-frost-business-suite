CREATE TYPE "FleetVehicleCategory" AS ENUM ('CAR', 'TRUCK');

ALTER TABLE "FleetVehicle" ADD COLUMN "category" "FleetVehicleCategory" NOT NULL DEFAULT 'CAR';
ALTER TABLE "FleetVehicle" ADD COLUMN "avatarFileAssetId" TEXT;
ALTER TABLE "FleetDriver" ADD COLUMN "avatarFileAssetId" TEXT;
-- Classify existing vehicles from their recorded type; trips are unambiguously
-- heavy-vehicle usage and therefore also keep those vehicles in the truck list.
UPDATE "FleetVehicle"
SET "category" = 'TRUCK'
WHERE lower(coalesce("type",'')) ~ '(truck|lorry|tipper|tractor|semi|trailer|freight)'
   OR EXISTS (SELECT 1 FROM "FleetTrip" t WHERE t."vehicleId" = "FleetVehicle"."id");

-- Trucks do not carry car remittance targets. Historical submissions stay intact.
UPDATE "FleetVehicle"
SET "salesTargetPeriod" = NULL, "salesTargetAmount" = NULL
WHERE "category" = 'TRUCK';

-- Preserve an audit snapshot before removing accidental vehicle assignments
-- created for organization owners/admins by the old permission-only backfill.
INSERT INTO "FleetVehicleDriverHistory"
  ("id", "organizationId", "vehicleId", "previousDriverId", "previousDriverName", "newDriverId", "newDriverName", "changedAt")
SELECT 'mig_owner_admin_unassign_' || v."id", v."organizationId", v."id", d."id", d."name", NULL, NULL, CURRENT_TIMESTAMP
FROM "FleetVehicle" v
JOIN "FleetDriver" d ON d."id" = v."assignedDriverId" AND d."organizationId" = v."organizationId"
JOIN "OrganizationMember" m ON m."organizationId" = v."organizationId" AND m."userId" = d."userId" AND m."status" = 'ACTIVE'
JOIN "Role" r ON r."id" = m."roleId" AND r."isSystem" = true AND r."name" IN ('Organization Owner','Organization Admin');

UPDATE "FleetVehicle" v
SET "assignedDriverId" = NULL
FROM "FleetDriver" d
JOIN "OrganizationMember" m ON m."userId" = d."userId" AND m."status" = 'ACTIVE'
JOIN "Role" r ON r."id" = m."roleId" AND r."isSystem" = true AND r."name" IN ('Organization Owner','Organization Admin')
WHERE v."assignedDriverId" = d."id" AND v."organizationId" = d."organizationId" AND m."organizationId" = v."organizationId";

CREATE INDEX "FleetVehicle_organizationId_category_idx" ON "FleetVehicle"("organizationId", "category");
CREATE INDEX "FleetVehicle_avatarFileAssetId_idx" ON "FleetVehicle"("avatarFileAssetId");
CREATE INDEX "FleetDriver_avatarFileAssetId_idx" ON "FleetDriver"("avatarFileAssetId");
ALTER TABLE "FleetVehicle" ADD CONSTRAINT "FleetVehicle_avatarFileAssetId_fkey" FOREIGN KEY ("avatarFileAssetId") REFERENCES "FileAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FleetDriver" ADD CONSTRAINT "FleetDriver_avatarFileAssetId_fkey" FOREIGN KEY ("avatarFileAssetId") REFERENCES "FileAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
