import { NextResponse } from "next/server";
import { hasPermission, PERMISSIONS } from "@/lib/auth/permissions";
import { getCurrentTenant } from "@/lib/tenant";
import { db } from "@/lib/db";

const liveWindowMs = 2 * 60_000;

function isPoint(value: unknown): value is { latitude: number; longitude: number; accuracy: number | null } {
  if (!value || typeof value !== "object") return false;
  const point = value as Record<string, unknown>;
  return typeof point.latitude === "number" && Number.isFinite(point.latitude) && point.latitude >= -90 && point.latitude <= 90 &&
    typeof point.longitude === "number" && Number.isFinite(point.longitude) && point.longitude >= -180 && point.longitude <= 180 &&
    (point.accuracy === null || point.accuracy === undefined || (typeof point.accuracy === "number" && Number.isFinite(point.accuracy) && point.accuracy >= 0 && point.accuracy <= 100_000));
}

function withinDestinationFence(latitude: number, longitude: number, destLatitude: number, destLongitude: number) {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(destLatitude - latitude);
  const dLng = radians(destLongitude - longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(latitude)) * Math.cos(radians(destLatitude)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) <= 300;
}

export async function GET(request: Request) {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VIEW) || hasPermission(tenant, PERMISSIONS.FLEET_DRIVERS_MANAGE);
  const canViewOwn = hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE);
  const ownOnly = new URL(request.url).searchParams.get("scope") === "self";
  if (!canManage && !canViewOwn) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const freshAfter = new Date(Date.now() - liveWindowMs);
  const drivers = await db.fleetDriver.findMany({
    where: {
      organizationId: tenant.organizationId,
      status: "ACTIVE",
      userId: canManage && !ownOnly ? { not: null } : tenant.userId,
      gpsUpdatedAt: { gte: freshAfter },
      currentLatitude: { not: null },
      currentLongitude: { not: null },
    },
    select: {
      id: true,
      name: true,
      currentLatitude: true,
      currentLongitude: true,
      gpsAccuracyMeters: true,
      gpsUpdatedAt: true,
      assignedVehicles: { where: { status: { in: ["AVAILABLE", "ASSIGNED"] } }, select: { plateNumber: true }, take: 3 },
    },
    orderBy: { gpsUpdatedAt: "desc" },
    take: 100,
  });
  return NextResponse.json({ drivers: drivers.map((driver) => ({
    id: driver.id,
    name: driver.name,
    latitude: Number(driver.currentLatitude),
    longitude: Number(driver.currentLongitude),
    accuracy: driver.gpsAccuracyMeters === null ? null : Number(driver.gpsAccuracyMeters),
    updatedAt: driver.gpsUpdatedAt?.toISOString() ?? null,
    vehicles: driver.assignedVehicles.map((vehicle) => vehicle.plateNumber),
  })) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet") || !hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid-location" }, { status: 400 }); }
  if (!isPoint(body)) return NextResponse.json({ error: "invalid-location" }, { status: 400 });
  const driver = await db.fleetDriver.findFirst({ where: { organizationId: tenant.organizationId, userId: tenant.userId, status: "ACTIVE" }, select: { id: true } });
  if (!driver) return NextResponse.json({ error: "active-driver-not-found" }, { status: 404 });
  const now = new Date();
  await db.$transaction(async (tx) => {
    await tx.fleetDriver.update({
      where: { id: driver.id },
      data: { currentLatitude: body.latitude, currentLongitude: body.longitude, gpsAccuracyMeters: body.accuracy ?? null, gpsUpdatedAt: now },
    });
    const activeTrips = await tx.fleetTrip.findMany({
      where: { organizationId: tenant.organizationId, driverId: driver.id, status: "IN_TRANSIT" },
      select: { id: true, destinationLatitude: true, destinationLongitude: true, destinationGeofenceEnteredAt: true },
      take: 10,
    });
    for (const trip of activeTrips) {
      const enteredFence = !trip.destinationGeofenceEnteredAt && trip.destinationLatitude !== null && trip.destinationLongitude !== null && (body.accuracy == null || body.accuracy <= 100) &&
        withinDestinationFence(body.latitude, body.longitude, Number(trip.destinationLatitude), Number(trip.destinationLongitude));
      await tx.fleetTrip.update({
        where: { id: trip.id },
        data: {
          latestLatitude: body.latitude,
          latestLongitude: body.longitude,
          gpsAccuracyMeters: body.accuracy ?? null,
          gpsUpdatedAt: now,
          ...(enteredFence ? { destinationGeofenceEnteredAt: now } : {}),
        },
      });
    }
  });
  return NextResponse.json({ updatedAt: now.toISOString() }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE() {
  const tenant = await getCurrentTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!tenant.accessibleModuleKeys.includes("fleet") || !hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const driver = await db.fleetDriver.findFirst({ where: { organizationId: tenant.organizationId, userId: tenant.userId, status: "ACTIVE" }, select: { id: true } });
  if (!driver) return NextResponse.json({ error: "active-driver-not-found" }, { status: 404 });
  await db.$transaction([
    db.fleetDriver.update({ where: { id: driver.id }, data: { currentLatitude: null, currentLongitude: null, gpsAccuracyMeters: null, gpsUpdatedAt: null } }),
    db.fleetTrip.updateMany({ where: { organizationId: tenant.organizationId, driverId: driver.id, status: "IN_TRANSIT" }, data: { latestLatitude: null, latestLongitude: null, gpsAccuracyMeters: null, gpsUpdatedAt: null } }),
  ]);
  return NextResponse.json({ cleared: true }, { headers: { "Cache-Control": "no-store" } });
}
