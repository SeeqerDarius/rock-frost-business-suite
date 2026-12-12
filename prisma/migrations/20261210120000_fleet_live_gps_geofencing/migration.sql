ALTER TABLE "FleetTrip"
  ADD COLUMN "originLatitude" DECIMAL(10,7),
  ADD COLUMN "originLongitude" DECIMAL(10,7),
  ADD COLUMN "destinationLatitude" DECIMAL(10,7),
  ADD COLUMN "destinationLongitude" DECIMAL(10,7),
  ADD COLUMN "locationCoordinatesExpireAt" TIMESTAMP(3),
  ADD COLUMN "destinationGeofenceEnteredAt" TIMESTAMP(3),
  ADD COLUMN "latestLatitude" DECIMAL(10,7),
  ADD COLUMN "latestLongitude" DECIMAL(10,7),
  ADD COLUMN "gpsAccuracyMeters" DECIMAL(9,2),
  ADD COLUMN "gpsUpdatedAt" TIMESTAMP(3);

ALTER TABLE "FleetDriver"
  ADD COLUMN "currentLatitude" DECIMAL(10,7),
  ADD COLUMN "currentLongitude" DECIMAL(10,7),
  ADD COLUMN "gpsAccuracyMeters" DECIMAL(9,2),
  ADD COLUMN "gpsUpdatedAt" TIMESTAMP(3);

ALTER TABLE "FleetTrip"
  ADD CONSTRAINT "FleetTrip_origin_coordinates_pair_check"
    CHECK (("originLatitude" IS NULL) = ("originLongitude" IS NULL)),
  ADD CONSTRAINT "FleetTrip_destination_coordinates_pair_check"
    CHECK (("destinationLatitude" IS NULL) = ("destinationLongitude" IS NULL)),
  ADD CONSTRAINT "FleetTrip_latest_coordinates_pair_check"
    CHECK (("latestLatitude" IS NULL) = ("latestLongitude" IS NULL)),
  ADD CONSTRAINT "FleetTrip_origin_latitude_check"
    CHECK ("originLatitude" IS NULL OR "originLatitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "FleetTrip_origin_longitude_check"
    CHECK ("originLongitude" IS NULL OR "originLongitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "FleetTrip_destination_latitude_check"
    CHECK ("destinationLatitude" IS NULL OR "destinationLatitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "FleetTrip_destination_longitude_check"
    CHECK ("destinationLongitude" IS NULL OR "destinationLongitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "FleetTrip_latest_latitude_check"
    CHECK ("latestLatitude" IS NULL OR "latestLatitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "FleetTrip_latest_longitude_check"
    CHECK ("latestLongitude" IS NULL OR "latestLongitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "FleetTrip_gps_accuracy_check"
    CHECK ("gpsAccuracyMeters" IS NULL OR "gpsAccuracyMeters" >= 0);

CREATE INDEX "FleetTrip_locationCoordinatesExpireAt_idx" ON "FleetTrip"("locationCoordinatesExpireAt");
CREATE INDEX "FleetDriver_organizationId_gpsUpdatedAt_idx" ON "FleetDriver"("organizationId", "gpsUpdatedAt");

ALTER TABLE "FleetDriver"
  ADD CONSTRAINT "FleetDriver_current_coordinates_pair_check"
    CHECK (("currentLatitude" IS NULL) = ("currentLongitude" IS NULL)),
  ADD CONSTRAINT "FleetDriver_current_latitude_check"
    CHECK ("currentLatitude" IS NULL OR "currentLatitude" BETWEEN -90 AND 90),
  ADD CONSTRAINT "FleetDriver_current_longitude_check"
    CHECK ("currentLongitude" IS NULL OR "currentLongitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "FleetDriver_gps_accuracy_check"
    CHECK ("gpsAccuracyMeters" IS NULL OR "gpsAccuracyMeters" >= 0);
