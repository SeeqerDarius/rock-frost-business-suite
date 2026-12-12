"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireModuleAccess } from "@/lib/auth/module-access";
import { hasPermission, PERMISSIONS } from "@/lib/auth/permissions";
import { getServerAuthSession } from "@/lib/auth/session";
import { logAuditEvent } from "@/lib/audit";
import { cuid, moneyAmount, parseIndexedFormRows, parseWithSchema } from "@/lib/validation";
import { zonedDateTime } from "@/lib/timezone";
import { postFleetVehicleExpense } from "@/modules/fleet/accounting";
import { completeFleetTrip, createFleetTrip, FleetTripConflictError, FleetTripInputError, FleetTripNotFoundError } from "@/modules/fleet/trips";

const optionalDecimal3 = z.preprocess((value) => typeof value === "string" && !value.trim() ? undefined : value,
  z.string().regex(/^\d{1,11}(\.\d{1,3})?$/).optional());
const optionalMoney = z.preprocess((value) => typeof value === "string" && !value.trim() ? undefined : value, moneyAmount.optional());
const optionalLatitude = z.preprocess((value) => typeof value === "string" && !value.trim() ? undefined : value, z.coerce.number().min(-90).max(90).optional());
const optionalLongitude = z.preprocess((value) => typeof value === "string" && !value.trim() ? undefined : value, z.coerce.number().min(-180).max(180).optional());
const tripSchema = z.object({
  vehicleId: cuid,
  driverId: z.preprocess((value) => typeof value === "string" && !value.trim() ? undefined : value, cuid.optional()),
  waybillNumber: z.string().trim().min(1).max(80),
  origin: z.string().trim().min(1).max(160),
  destination: z.string().trim().min(1).max(160),
  originLatitude: optionalLatitude,
  originLongitude: optionalLongitude,
  destinationLatitude: optionalLatitude,
  destinationLongitude: optionalLongitude,
  departedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  odometerStartKm: z.coerce.number().int().min(0).max(2_000_000),
  fuelType: z.enum(["DIESEL", "PETROL", "LPG", "OTHER"]),
  fuelOpeningLiters: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
  fuelPurchasedLiters: optionalDecimal3,
  fuelPurchaseAmount: optionalMoney,
  fuelStation: z.string().trim().max(160).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const cargoSchema = z.array(z.object({
  goodsName: z.string().trim().min(1).max(160),
  quantity: optionalDecimal3,
  quantityUnit: z.string().trim().max(40).optional(),
  weightKg: optionalDecimal3,
})).min(1).max(20);

function clean(value: FormDataEntryValue | null) {
  const result = String(value ?? "").trim();
  return result || undefined;
}

function routeError(error: unknown) {
  if (error instanceof FleetTripNotFoundError) return "not-found";
  if (error instanceof FleetTripInputError) return "invalid-input";
  if (error instanceof FleetTripConflictError) return "trip-conflict";
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    const target = Array.isArray(error.meta?.target) ? error.meta.target.join(" ") : String(error.meta?.target ?? "");
    return target.includes("waybillNumber") ? "duplicate-waybill" : "vehicle-active-trip";
  }
  return null;
}

export async function createFleetTripAction(formData: FormData): Promise<void> {
  const tenant = await requireModuleAccess("fleet");
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VEHICLES_MANAGE);
  const canSubmitAsDriver = hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE);
  if (!canManage && !canSubmitAsDriver) redirect("/app/fleet/trips?error=forbidden");
  const session = await getServerAuthSession();
  if (!session?.user?.id) redirect("/login");

  const parsed = parseWithSchema(tripSchema, {
    vehicleId: clean(formData.get("vehicleId")),
    driverId: canManage ? clean(formData.get("driverId")) : undefined,
    waybillNumber: clean(formData.get("waybillNumber")),
    origin: clean(formData.get("origin")),
    destination: clean(formData.get("destination")),
    originLatitude: clean(formData.get("originLatitude")),
    originLongitude: clean(formData.get("originLongitude")),
    destinationLatitude: clean(formData.get("destinationLatitude")),
    destinationLongitude: clean(formData.get("destinationLongitude")),
    departedAt: clean(formData.get("departedAt")),
    odometerStartKm: clean(formData.get("odometerStartKm")),
    fuelType: clean(formData.get("fuelType")),
    fuelOpeningLiters: clean(formData.get("fuelOpeningLiters")),
    fuelPurchasedLiters: clean(formData.get("fuelPurchasedLiters")),
    fuelPurchaseAmount: clean(formData.get("fuelPurchaseAmount")),
    fuelStation: clean(formData.get("fuelStation")),
    notes: clean(formData.get("notes")),
  });
  const rawCargo = parseIndexedFormRows(formData, "cargo", ["goodsName", "quantity", "quantityUnit", "weightKg"])
    .filter((row) => Object.values(row).some(Boolean));
  const cargoParsed = parseWithSchema(cargoSchema, rawCargo);
  if (!parsed.success || !cargoParsed.success) redirect("/app/fleet/trips?error=invalid-input");

  let departedAt: Date;
  try {
    departedAt = zonedDateTime(parsed.data.departedAt, tenant.organization.timezone || "UTC");
  } catch {
    redirect("/app/fleet/trips?error=invalid-input");
  }
  try {
    const result = await createFleetTrip(tenant.organizationId, {
      ...parsed.data,
      departedAt,
      fuelPurchaseAmount: parsed.data.fuelPurchaseAmount ?? null,
      fuelPurchasedLiters: parsed.data.fuelPurchasedLiters ?? null,
      fuelStation: parsed.data.fuelStation ?? null,
      notes: parsed.data.notes ?? null,
      cargoItems: cargoParsed.data.map((item) => ({
        goodsName: item.goodsName,
        quantity: item.quantity ?? null,
        quantityUnit: item.quantityUnit ?? null,
        weightKg: item.weightKg ?? null,
      })),
    }, session.user.id, canManage ? undefined : session.user.id);
    if (result.fuelExpense) {
      await postFleetVehicleExpense(tenant.organizationId, result.fuelExpense, `Fuel purchase for trip ${result.trip.waybillNumber}`, session.user.id);
    }
    await logAuditEvent({
      organizationId: tenant.organizationId,
      userId: session.user.id,
      module: "fleet",
      action: "fleet.trip.started",
      entityName: "FleetTrip",
      entityId: result.trip.id,
      metadata: { waybillNumber: result.trip.waybillNumber, vehicleId: result.trip.vehicleId, driverId: result.trip.driverId, cargoLineCount: cargoParsed.data.length, fuelExpenseId: result.fuelExpense?.id ?? null },
    });
  } catch (error) {
    const code = routeError(error);
    if (code) redirect(`/app/fleet/trips?error=${code}`);
    throw error;
  }

  for (const path of ["/app/fleet/trips", "/app/fleet/driver-portal", "/app/fleet/vehicles", "/app/fleet/vehicle-expenses"]) revalidatePath(path);
  redirect("/app/fleet/trips?saved=1");
}

export async function completeFleetTripAction(formData: FormData): Promise<void> {
  const tenant = await requireModuleAccess("fleet");
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VEHICLES_MANAGE);
  const canSubmitAsDriver = hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE);
  if (!canManage && !canSubmitAsDriver) redirect("/app/fleet/trips?error=forbidden");
  const session = await getServerAuthSession();
  if (!session?.user?.id) redirect("/login");
  const tripId = clean(formData.get("tripId"));
  const arrivedInput = clean(formData.get("arrivedAt"));
  const odometerEndKm = Number(formData.get("odometerEndKm"));
  const fuelRemainingLiters = clean(formData.get("fuelRemainingLiters"));
  if (!tripId || !arrivedInput || !Number.isInteger(odometerEndKm) || odometerEndKm < 0 || odometerEndKm > 2_000_000 || !fuelRemainingLiters || !/^\d{1,9}(\.\d{1,3})?$/.test(fuelRemainingLiters)) {
    redirect("/app/fleet/trips?error=invalid-input");
  }
  let arrivedAt: Date;
  try {
    arrivedAt = zonedDateTime(arrivedInput, tenant.organization.timezone || "UTC");
  } catch {
    redirect("/app/fleet/trips?error=invalid-input");
  }
  try {
    const trip = await completeFleetTrip(tenant.organizationId, tripId, { arrivedAt, odometerEndKm, fuelRemainingLiters }, canManage ? undefined : session.user.id);
    await logAuditEvent({ organizationId: tenant.organizationId, userId: session.user.id, module: "fleet", action: "fleet.trip.completed", entityName: "FleetTrip", entityId: trip.id, metadata: { waybillNumber: trip.waybillNumber, odometerEndKm, fuelRemainingLiters } });
  } catch (error) {
    const code = routeError(error);
    if (code) redirect(`/app/fleet/trips?error=${code}`);
    throw error;
  }
  for (const path of ["/app/fleet/trips", "/app/fleet/driver-portal", "/app/fleet/vehicles"]) revalidatePath(path);
  redirect("/app/fleet/trips?saved=1");
}
