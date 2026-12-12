import { timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || !authorization) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(authorization);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  const [expiredCoordinateSets, staleDriverLocations] = await db.$transaction([
    db.fleetTrip.updateMany({
      where: { locationCoordinatesExpireAt: { lte: now } },
      data: {
        originLatitude: null,
        originLongitude: null,
        destinationLatitude: null,
        destinationLongitude: null,
        locationCoordinatesExpireAt: null,
        destinationGeofenceEnteredAt: null,
      },
    }),
    db.fleetDriver.updateMany({
      where: { gpsUpdatedAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } },
      data: { currentLatitude: null, currentLongitude: null, gpsAccuracyMeters: null, gpsUpdatedAt: null },
    }),
  ]);
  return Response.json({ ok: true, expiredLocationCoordinateSets: expiredCoordinateSets.count, clearedStaleDriverLocations: staleDriverLocations.count });
}
