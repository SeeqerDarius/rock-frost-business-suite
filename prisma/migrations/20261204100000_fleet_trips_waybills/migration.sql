CREATE TYPE "FleetTripStatus" AS ENUM ('IN_TRANSIT', 'COMPLETED', 'CANCELLED');
CREATE TYPE "FleetFuelType" AS ENUM ('DIESEL', 'PETROL', 'LPG', 'OTHER');

CREATE TABLE "FleetTrip" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "branchId" TEXT,
  "vehicleId" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "waybillNumber" TEXT NOT NULL,
  "origin" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "status" "FleetTripStatus" NOT NULL DEFAULT 'IN_TRANSIT',
  "departedAt" TIMESTAMP(3) NOT NULL,
  "arrivedAt" TIMESTAMP(3),
  "odometerStartKm" INTEGER NOT NULL,
  "odometerEndKm" INTEGER,
  "fuelType" "FleetFuelType" NOT NULL,
  "fuelOpeningLiters" DECIMAL(12,3) NOT NULL,
  "fuelPurchasedLiters" DECIMAL(12,3) NOT NULL DEFAULT 0,
  "fuelPurchaseAmount" DECIMAL(12,2),
  "fuelStation" TEXT,
  "fuelRemainingLiters" DECIMAL(12,3),
  "notes" TEXT,
  "submittedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FleetTrip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FleetTripCargo" (
  "id" TEXT NOT NULL,
  "tripId" TEXT NOT NULL,
  "goodsName" TEXT NOT NULL,
  "quantity" DECIMAL(14,3),
  "quantityUnit" TEXT,
  "weightKg" DECIMAL(14,3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FleetTripCargo_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "FleetVehicleExpense" ADD COLUMN "fleetTripId" TEXT;
CREATE UNIQUE INDEX "FleetVehicleExpense_fleetTripId_key" ON "FleetVehicleExpense"("fleetTripId");

CREATE UNIQUE INDEX "FleetTrip_organizationId_waybillNumber_key" ON "FleetTrip"("organizationId", "waybillNumber");
CREATE INDEX "FleetTrip_organizationId_status_departedAt_idx" ON "FleetTrip"("organizationId", "status", "departedAt");
CREATE INDEX "FleetTrip_vehicleId_departedAt_idx" ON "FleetTrip"("vehicleId", "departedAt");
CREATE INDEX "FleetTrip_driverId_departedAt_idx" ON "FleetTrip"("driverId", "departedAt");
CREATE INDEX "FleetTrip_branchId_idx" ON "FleetTrip"("branchId");
CREATE INDEX "FleetTripCargo_tripId_idx" ON "FleetTripCargo"("tripId");
CREATE UNIQUE INDEX "FleetTrip_one_active_per_vehicle_idx" ON "FleetTrip"("organizationId", "vehicleId") WHERE "status" = 'IN_TRANSIT';

ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "FleetVehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "FleetDriver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FleetTripCargo" ADD CONSTRAINT "FleetTripCargo_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "FleetTrip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FleetVehicleExpense" ADD CONSTRAINT "FleetVehicleExpense_fleetTripId_fkey" FOREIGN KEY ("fleetTripId") REFERENCES "FleetTrip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_odometer_check" CHECK ("odometerStartKm" >= 0 AND ("odometerEndKm" IS NULL OR "odometerEndKm" >= "odometerStartKm"));
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_fuel_amounts_check" CHECK ("fuelOpeningLiters" >= 0 AND "fuelPurchasedLiters" >= 0 AND ("fuelPurchaseAmount" IS NULL OR "fuelPurchaseAmount" > 0) AND ("fuelRemainingLiters" IS NULL OR ("fuelRemainingLiters" >= 0 AND "fuelRemainingLiters" <= "fuelOpeningLiters" + "fuelPurchasedLiters")));
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_fuel_purchase_pair_check" CHECK (("fuelPurchasedLiters" = 0 AND "fuelPurchaseAmount" IS NULL) OR ("fuelPurchasedLiters" > 0 AND "fuelPurchaseAmount" IS NOT NULL));
ALTER TABLE "FleetTrip" ADD CONSTRAINT "FleetTrip_completion_fields_check" CHECK (("status" = 'IN_TRANSIT' AND "arrivedAt" IS NULL AND "odometerEndKm" IS NULL AND "fuelRemainingLiters" IS NULL) OR ("status" = 'COMPLETED' AND "arrivedAt" IS NOT NULL AND "odometerEndKm" IS NOT NULL AND "fuelRemainingLiters" IS NOT NULL) OR "status" = 'CANCELLED');
ALTER TABLE "FleetTripCargo" ADD CONSTRAINT "FleetTripCargo_quantity_weight_check" CHECK (("quantity" IS NULL OR "quantity" > 0) AND ("weightKg" IS NULL OR "weightKg" > 0) AND ("quantity" IS NOT NULL OR "weightKg" IS NOT NULL));
