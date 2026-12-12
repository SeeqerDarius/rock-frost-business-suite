import "server-only";

import { db } from "@/lib/db";
import { Prisma, type FleetFuelType } from "@prisma/client";

export class FleetTripNotFoundError extends Error {}
export class FleetTripInputError extends Error {}
export class FleetTripConflictError extends Error {}

export interface FleetTripCargoInput {
  goodsName: string;
  quantity?: string | null;
  quantityUnit?: string | null;
  weightKg?: string | null;
}

export interface FleetTripInput {
  vehicleId: string;
  driverId?: string | null;
  waybillNumber: string;
  origin: string;
  destination: string;
  originLatitude?: number | null;
  originLongitude?: number | null;
  destinationLatitude?: number | null;
  destinationLongitude?: number | null;
  departedAt: Date;
  odometerStartKm: number;
  fuelType: FleetFuelType;
  fuelOpeningLiters: string;
  fuelPurchasedLiters?: string | null;
  fuelPurchaseAmount?: string | null;
  fuelStation?: string | null;
  notes?: string | null;
  cargoItems: FleetTripCargoInput[];
}

function decimal(value: string | null | undefined, label: string, allowZero = false) {
  if (!value) return new Prisma.Decimal(0);
  let parsed: Prisma.Decimal;
  try {
    parsed = new Prisma.Decimal(value);
  } catch {
    throw new FleetTripInputError(`${label} must be a valid number.`);
  }
  if (parsed.isNegative() || (!allowZero && parsed.isZero())) throw new FleetTripInputError(`${label} must be greater than zero.`);
  return parsed;
}

export async function listFleetTrips(organizationId: string, options: { driverUserId?: string; take?: number } = {}) {
  return db.fleetTrip.findMany({
    where: {
      organizationId,
      vehicle: { category: "TRUCK" },
      ...(options.driverUserId ? { driver: { userId: options.driverUserId } } : {}),
    },
    include: {
      vehicle: { select: { id: true, plateNumber: true, assetTag: true, type: true } },
      driver: { select: { id: true, name: true, userId: true } },
      cargoItems: true,
      fuelExpense: { select: { id: true } },
    },
    orderBy: [{ departedAt: "desc" }, { createdAt: "desc" }],
    take: options.take ?? 100,
  });
}

/** Creates an in-transit waybill and records any purchased fuel in the existing
 * vehicle-expense ledger in the same transaction. The caller posts that expense
 * to Accounting using the standard Fleet expense posting path. */
export async function createFleetTrip(
  organizationId: string,
  data: FleetTripInput,
  actorId: string,
  driverUserId?: string,
) {
  if (!data.waybillNumber.trim() || !data.origin.trim() || !data.destination.trim()) throw new FleetTripInputError("Complete the waybill, origin, and destination.");
  if (data.departedAt.getTime() > Date.now()) throw new FleetTripInputError("A trip can only be started at or before the current time.");
  if (!Number.isInteger(data.odometerStartKm) || data.odometerStartKm < 0) throw new FleetTripInputError("Enter a valid starting odometer reading in kilometres.");
  if (data.cargoItems.length === 0 || data.cargoItems.length > 20) throw new FleetTripInputError("Add between 1 and 20 cargo lines.");
  for (const [label, latitude, longitude] of [
    ["Origin", data.originLatitude, data.originLongitude],
    ["Destination", data.destinationLatitude, data.destinationLongitude],
  ] as const) {
    if ((latitude == null) !== (longitude == null) || (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude! < -180 || longitude! > 180))) {
      throw new FleetTripInputError(`${label} coordinates are invalid.`);
    }
  }
  const hasSelectedLocationCoordinates = data.originLatitude != null || data.destinationLatitude != null;
  const opening = decimal(data.fuelOpeningLiters, "Opening fuel", true);
  const purchased = decimal(data.fuelPurchasedLiters, "Purchased litres", true);
  const purchaseAmount = data.fuelPurchaseAmount ? decimal(data.fuelPurchaseAmount, "Fuel cost") : null;
  if (purchased.greaterThan(0) !== Boolean(purchaseAmount)) throw new FleetTripInputError("Enter both the litres purchased and their total cost.");
  const cargoItems = data.cargoItems.map((item) => {
    const quantity = item.quantity ? decimal(item.quantity, "Cargo quantity") : null;
    const weightKg = item.weightKg ? decimal(item.weightKg, "Cargo weight") : null;
    if (!item.goodsName.trim() || (!quantity && !weightKg)) throw new FleetTripInputError("Each cargo line needs a goods description and a quantity or weight.");
    return {
      goodsName: item.goodsName.trim(),
      quantity,
      quantityUnit: quantity ? item.quantityUnit?.trim() || null : null,
      weightKg,
    };
  });

  return db.$transaction(async (tx) => {
    const vehicle = await tx.fleetVehicle.findFirst({
      where: { id: data.vehicleId, organizationId },
      select: { id: true, branchId: true, mileage: true, category: true },
    });
    if (!vehicle) throw new FleetTripNotFoundError("Vehicle not found in this organization.");
    if (vehicle.category !== "TRUCK") throw new FleetTripInputError("Trips and waybills are available for trucks only.");
    if (vehicle.mileage !== null && data.odometerStartKm < vehicle.mileage) throw new FleetTripConflictError("The starting odometer cannot be below the vehicle's latest recorded mileage.");

    let driverId = data.driverId ?? null;
    if (driverUserId) {
      const driver = await tx.fleetDriver.findFirst({ where: { organizationId, userId: driverUserId, status: "ACTIVE" }, select: { id: true } });
      if (!driver) throw new FleetTripNotFoundError("Your login is not linked to an active driver profile.");
      const assignment = await tx.fleetVehicle.findFirst({ where: { id: vehicle.id, organizationId, assignedDriverId: driver.id }, select: { id: true } });
      if (!assignment) throw new FleetTripNotFoundError("This vehicle is not assigned to your driver profile.");
      driverId = driver.id;
    }
    if (!driverId) throw new FleetTripInputError("Choose a driver for this trip.");
    const driver = await tx.fleetDriver.findFirst({ where: { id: driverId, organizationId, status: "ACTIVE" }, select: { id: true } });
    if (!driver) throw new FleetTripNotFoundError("Choose an active driver from this organization.");

    const trip = await tx.fleetTrip.create({
      data: {
        organizationId,
        branchId: vehicle.branchId,
        vehicleId: vehicle.id,
        driverId: driver.id,
        waybillNumber: data.waybillNumber.trim().toLocaleUpperCase("en-US"),
        origin: data.origin.trim(),
        destination: data.destination.trim(),
        originLatitude: data.originLatitude ?? null,
        originLongitude: data.originLongitude ?? null,
        destinationLatitude: data.destinationLatitude ?? null,
        destinationLongitude: data.destinationLongitude ?? null,
        locationCoordinatesExpireAt: hasSelectedLocationCoordinates ? new Date(Date.now() + 29 * 24 * 60 * 60 * 1000) : null,
        departedAt: data.departedAt,
        odometerStartKm: data.odometerStartKm,
        fuelType: data.fuelType,
        fuelOpeningLiters: opening,
        fuelPurchasedLiters: purchased,
        fuelPurchaseAmount: purchaseAmount,
        fuelStation: data.fuelStation?.trim() || null,
        notes: data.notes?.trim() || null,
        submittedById: actorId,
        cargoItems: { create: cargoItems },
      },
      include: { cargoItems: true },
    });

    const fuelExpense = purchaseAmount
      ? await tx.fleetVehicleExpense.create({
          data: {
            organizationId,
            branchId: vehicle.branchId,
            vehicleId: vehicle.id,
            fleetTripId: trip.id,
            type: "FUEL",
            amount: purchaseAmount,
            date: data.departedAt,
            note: `Trip ${trip.waybillNumber}${data.fuelStation ? `, ${data.fuelStation.trim()}` : ""}`,
            createdById: actorId,
          },
        })
      : null;

    return { trip, fuelExpense };
  });
}

export async function completeFleetTrip(
  organizationId: string,
  tripId: string,
  data: { arrivedAt: Date; odometerEndKm: number; fuelRemainingLiters: string },
  driverUserId?: string,
) {
  if (!Number.isInteger(data.odometerEndKm) || data.odometerEndKm < 0 || data.odometerEndKm > 2_000_000) throw new FleetTripInputError("Enter a valid ending odometer reading in kilometres.");
  if (data.arrivedAt.getTime() > Date.now()) throw new FleetTripInputError("Arrival time cannot be in the future.");
  const remaining = decimal(data.fuelRemainingLiters, "Remaining fuel", true);
  return db.$transaction(async (tx) => {
    const trip = await tx.fleetTrip.findFirst({
      where: {
        id: tripId,
        organizationId,
        status: "IN_TRANSIT",
        ...(driverUserId ? { driver: { userId: driverUserId } } : {}),
      },
      include: { vehicle: { select: { mileage: true } } },
    });
    if (!trip) throw new FleetTripNotFoundError("Active trip not found for this organization or driver.");
    if (data.arrivedAt < trip.departedAt) throw new FleetTripInputError("Arrival time must be after departure time.");
    if (data.odometerEndKm < trip.odometerStartKm) throw new FleetTripInputError("Ending mileage cannot be below starting mileage.");
    if (trip.vehicle.mileage !== null && data.odometerEndKm < trip.vehicle.mileage) throw new FleetTripConflictError("Ending mileage cannot be below the vehicle's latest recorded mileage.");
    const availableFuel = new Prisma.Decimal(trip.fuelOpeningLiters).add(trip.fuelPurchasedLiters);
    if (remaining.greaterThan(availableFuel)) throw new FleetTripInputError("Remaining fuel cannot exceed opening fuel plus fuel purchased.");
    const updated = await tx.fleetTrip.update({
      where: { id: trip.id },
      data: {
        status: "COMPLETED",
        arrivedAt: data.arrivedAt,
        odometerEndKm: data.odometerEndKm,
        fuelRemainingLiters: remaining,
        latestLatitude: null,
        latestLongitude: null,
        gpsAccuracyMeters: null,
        gpsUpdatedAt: null,
      },
      include: { vehicle: { select: { id: true } } },
    });
    await tx.fleetVehicle.update({ where: { id: trip.vehicleId }, data: { mileage: data.odometerEndKm } });
    return updated;
  });
}
