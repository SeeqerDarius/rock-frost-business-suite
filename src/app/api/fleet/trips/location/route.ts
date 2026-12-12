import { NextResponse } from "next/server";
import { hasPermission, PERMISSIONS } from "@/lib/auth/permissions";
import { getCurrentTenant } from "@/lib/tenant";
import { db } from "@/lib/db";

const pointSchema = (value: unknown): value is { tripId: string; latitude: number; longitude: number; accuracy: number | null } => {
  if (!value || typeof value !== "object") return false;
  const point = value as Record<string, unknown>;
  return typeof point.tripId === "string" && point.tripId.length <= 40 &&
    typeof point.latitude === "number" && Number.isFinite(point.latitude) && point.latitude >= -90 && point.latitude <= 90 &&
    typeof point.longitude === "number" && Number.isFinite(point.longitude) && point.longitude >= -180 && point.longitude <= 180 &&
    (point.accuracy === null || point.accuracy === undefined || (typeof point.accuracy === "number" && Number.isFinite(point.accuracy) && point.accuracy >= 0 && point.accuracy <= 100_000));
};

function withinDestinationFence(latitude: number, longitude: number, destLatitude: number, destLongitude: number) {
  const toRadians = (value: number) => value * Math.PI / 180;
  const dLat = toRadians(destLatitude - latitude);
  const dLng = toRadians(destLongitude - longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(latitude)) * Math.cos(toRadians(destLatitude)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) <= 300;
}

export async function GET(request: Request) {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const tripId = new URL(request.url).searchParams.get("tripId");
  if (!tripId) return NextResponse.json({ error: "invalid-trip" }, { status: 400 });
  const trip = await db.fleetTrip.findFirst({
    where: { id: tripId, organizationId: tenant.organizationId, status: "IN_TRANSIT" },
    select: {
      id: true,
      driver: { select: { userId: true } },
      latestLatitude: true,
      latestLongitude: true,
      gpsAccuracyMeters: true,
      gpsUpdatedAt: true,
      destinationGeofenceEnteredAt: true,
    },
  });
  if (!trip) return NextResponse.json({ error: "not-found" }, { status: 404 });
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VIEW) || hasPermission(tenant, PERMISSIONS.FLEET_VEHICLES_MANAGE);
  const isAssignedDriver = trip.driver.userId === tenant.userId && hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE);
  if (!canManage && !isAssignedDriver) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({
    latitude: trip.latestLatitude,
    longitude: trip.latestLongitude,
    accuracy: trip.gpsAccuracyMeters,
    updatedAt: trip.gpsUpdatedAt,
    destinationFenceEnteredAt: trip.destinationGeofenceEnteredAt,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet") || !hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid-location" }, { status: 400 }); }
  if (!pointSchema(body)) return NextResponse.json({ error: "invalid-location" }, { status: 400 });

  const trip = await db.fleetTrip.findFirst({
    where: { id: body.tripId, organizationId: tenant.organizationId, status: "IN_TRANSIT", driver: { userId: tenant.userId, status: "ACTIVE" } },
    select: { id: true, destinationLatitude: true, destinationLongitude: true, destinationGeofenceEnteredAt: true, gpsUpdatedAt: true },
  });
  if (!trip) return NextResponse.json({ error: "active-trip-not-found" }, { status: 404 });
  const now = new Date();
  if (trip.gpsUpdatedAt && now.getTime() - trip.gpsUpdatedAt.getTime() < 5_000) {
    return NextResponse.json({ updatedAt: trip.gpsUpdatedAt, destinationFenceEnteredAt: trip.destinationGeofenceEnteredAt }, { headers: { "Cache-Control": "no-store" } });
  }
  const enteredFence = !trip.destinationGeofenceEnteredAt && trip.destinationLatitude !== null && trip.destinationLongitude !== null && (body.accuracy == null || body.accuracy <= 100) &&
    withinDestinationFence(body.latitude, body.longitude, Number(trip.destinationLatitude), Number(trip.destinationLongitude));
  const updated = await db.fleetTrip.update({
    where: { id: trip.id },
    data: {
      latestLatitude: body.latitude,
      latestLongitude: body.longitude,
      gpsAccuracyMeters: body.accuracy ?? null,
      gpsUpdatedAt: now,
      ...(enteredFence ? { destinationGeofenceEnteredAt: now } : {}),
    },
    select: { gpsUpdatedAt: true, destinationGeofenceEnteredAt: true },
  });
  return NextResponse.json({ updatedAt: updated.gpsUpdatedAt, destinationFenceEnteredAt: updated.destinationGeofenceEnteredAt }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(request: Request) {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet") || !hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const tripId = new URL(request.url).searchParams.get("tripId");
  if (!tripId) return NextResponse.json({ error: "invalid-trip" }, { status: 400 });
  const result = await db.fleetTrip.updateMany({
    where: { id: tripId, organizationId: tenant.organizationId, status: "IN_TRANSIT", driver: { userId: tenant.userId, status: "ACTIVE" } },
    data: { latestLatitude: null, latestLongitude: null, gpsAccuracyMeters: null, gpsUpdatedAt: null },
  });
  if (result.count === 0) return NextResponse.json({ error: "active-trip-not-found" }, { status: 404 });
  return NextResponse.json({ cleared: true }, { headers: { "Cache-Control": "no-store" } });
}
