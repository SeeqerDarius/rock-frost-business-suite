import { redirect } from "next/navigation";
import Link from "next/link";
import { ClipboardList, Lock, Truck } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/feedback/empty-state";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireModuleAccess } from "@/lib/auth/module-access";
import { getServerAuthSession } from "@/lib/auth/session";
import { hasPermission, PERMISSIONS } from "@/lib/auth/permissions";
import { toZonedDateTimeInput } from "@/lib/timezone";
import { listFleetTrips } from "@/modules/fleet/trips";
import { getFleetDriverWorkspace, listActiveDriversWithAssignments, listFleetVehicles } from "@/modules/fleet/service";
import { completeFleetTripAction, createFleetTripAction } from "./actions";
import { TripEntryForm } from "./trip-entry-form";
import { LiveTripLocationPanel } from "./live-trip-location";

const ERROR_MESSAGES: Record<string, string> = {
  forbidden: "Your role does not have access to trip records.",
  "invalid-input": "Check the waybill, dates, mileage, fuel figures, and cargo details.",
  "not-found": "The selected vehicle or driver is no longer available to this organization or driver.",
  "trip-conflict": "The odometer reading conflicts with the latest vehicle mileage.",
  "duplicate-waybill": "That waybill number has already been used in this organization.",
  "vehicle-active-trip": "This vehicle already has an active trip. Complete it before starting another.",
};

function number(value: unknown, digits = 2) {
  return Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: digits });
}

export default async function FleetTripsPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { saved, error } = await searchParams;
  const tenant = await requireModuleAccess("fleet");
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VEHICLES_MANAGE);
  const canViewAll = hasPermission(tenant, PERMISSIONS.FLEET_VIEW);
  const canSubmitAsDriver = hasPermission(tenant, PERMISSIONS.FLEET_DRIVER_SELF_SERVICE);
  if (!canManage && !canViewAll && !canSubmitAsDriver) {
    return <EmptyState icon={Lock} title="You do not have access to trip records" description="Trip records are limited to Fleet staff and assigned drivers." />;
  }
  const session = await getServerAuthSession();
  if (!session?.user?.id) redirect("/login");
  const driverOnly = !canManage && !canViewAll;

  const [driver, vehicles, drivers, trips] = await Promise.all([
    driverOnly ? getFleetDriverWorkspace(tenant.organizationId, session.user.id) : Promise.resolve(null),
    canManage || canViewAll ? listFleetVehicles(tenant.organizationId) : Promise.resolve([]),
    canManage ? listActiveDriversWithAssignments(tenant.organizationId) : Promise.resolve([]),
    listFleetTrips(tenant.organizationId, driverOnly ? { driverUserId: session.user.id } : {}),
  ]);
  if (driverOnly && !driver) {
    return <EmptyState icon={Truck} title="Your login is not linked to an active driver" description="Ask a Fleet Manager to link your login to a driver profile and assign you to a vehicle." />;
  }

  const vehicleOptions = driverOnly
    ? (driver?.assignedVehicles ?? []).filter((vehicle) => vehicle.category === "TRUCK").map((vehicle) => ({ id: vehicle.id, plateNumber: vehicle.plateNumber, assetTag: vehicle.assetTag, type: vehicle.type }))
    : vehicles.filter((vehicle) => vehicle.category === "TRUCK").map((vehicle) => ({ id: vehicle.id, plateNumber: vehicle.plateNumber, assetTag: vehicle.assetTag, type: vehicle.type }));
  const driverOptions = drivers.map((item) => ({ id: item.id, name: item.name }));
  const nowInput = toZonedDateTimeInput(new Date(), tenant.organization.timezone || "UTC");
  const formatter = new Intl.DateTimeFormat(tenant.organization.locale || "en", { dateStyle: "medium", timeStyle: "short", timeZone: tenant.organization.timezone || "UTC" });
  const currency = tenant.organization.currency || "GHS";

  return (
    <div className="space-y-6">
      <PageHeader title="Trips & waybills" description="Record truck journeys, goods, odometer readings, and fuel from departure through arrival." />
      {saved ? <p role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700">Trip record saved.</p> : null}
      {error && ERROR_MESSAGES[error] ? <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{ERROR_MESSAGES[error]}</p> : null}

      {(canManage || driverOnly) ? (
        <Card>
          <CardHeader>
            <CardTitle>Start a trip</CardTitle>
            <CardDescription>Enter the waybill, route, departure readings, and each type of goods carried. Arrival readings are entered when the vehicle returns.</CardDescription>
          </CardHeader>
          <CardContent>
            {vehicleOptions.length === 0 ? (
              <EmptyState icon={Truck} title="No truck available" description={driverOnly ? "A Fleet Manager must assign a truck before you can start a trip." : "Register a truck and an active driver before logging a trip."} />
            ) : (
              <TripEntryForm action={createFleetTripAction} vehicles={vehicleOptions} drivers={driverOptions} managerEntry={canManage} timezone={tenant.organization.timezone || "UTC"} defaultDepartedAt={nowInput} mapsConfigured={Boolean(process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY)} />
            )}
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3" aria-labelledby="trip-history-title">
        <div>
          <h2 id="trip-history-title" className="text-xl font-semibold">{driverOnly ? "My trips" : "Trip records"}</h2>
          <p className="text-sm text-muted-foreground">{driverOnly ? "Your recent waybills and in-progress journeys." : "Recent waybills across the organization."}</p>
        </div>
        {trips.length === 0 ? (
          <EmptyState icon={ClipboardList} title="No trips recorded" description="Started trips and completed waybills will appear here." />
        ) : (
          <div className="space-y-4">
            {trips.map((trip) => {
              const fuelUsed = trip.fuelRemainingLiters === null ? null : Number(trip.fuelOpeningLiters) + Number(trip.fuelPurchasedLiters) - Number(trip.fuelRemainingLiters);
              const distance = trip.odometerEndKm === null ? null : trip.odometerEndKm - trip.odometerStartKm;
              return (
                <Card key={trip.id}>
                  <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <CardTitle className="flex flex-wrap items-center gap-2">Waybill {trip.waybillNumber}<Badge variant={trip.status === "COMPLETED" ? "default" : trip.status === "IN_TRANSIT" ? "secondary" : "outline"}>{trip.status === "IN_TRANSIT" ? "In transit" : trip.status === "COMPLETED" ? "Completed" : "Cancelled"}</Badge></CardTitle>
                      <CardDescription>{trip.vehicle.plateNumber} · {trip.driver.name} · Departed {formatter.format(trip.departedAt)}</CardDescription>
                    </div>
                    {canManage ? <Button nativeButton={false} render={<Link href="/app/fleet/vehicles?category=TRUCK" />} variant="outline" size="sm">Vehicles</Button> : null}
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div><p className="text-xs text-muted-foreground">Route</p><p className="font-medium">{trip.origin} to {trip.destination}</p></div>
                      <div><p className="text-xs text-muted-foreground">Odometer</p><p>{number(trip.odometerStartKm, 0)} km{trip.odometerEndKm === null ? " (start)" : ` to ${number(trip.odometerEndKm, 0)} km, ${number(distance, 0)} km travelled`}</p></div>
                      <div><p className="text-xs text-muted-foreground">Fuel</p><p>{trip.fuelType.toLowerCase()} · {number(trip.fuelOpeningLiters, 3)} L at start · {number(trip.fuelPurchasedLiters, 3)} L purchased{fuelUsed === null ? "" : ` · ${number(fuelUsed, 3)} L used`}</p><p className="text-xs text-muted-foreground">{trip.fuelRemainingLiters === null ? "Arrival fuel not entered" : `${number(trip.fuelRemainingLiters, 3)} L left after trip`}</p>{trip.fuelPurchaseAmount ? <p className="text-xs text-muted-foreground">Fuel cost: {currency} {number(trip.fuelPurchaseAmount)}</p> : null}</div>
                      <div><p className="text-xs text-muted-foreground">Arrival</p><p>{trip.arrivedAt ? formatter.format(trip.arrivedAt) : "Not completed"}</p></div>
                    </div>
                    {trip.status === "IN_TRANSIT" ? <LiveTripLocationPanel
                      tripId={trip.id}
                      canShare={trip.driver.userId === session.user.id && canSubmitAsDriver}
                      initialPosition={trip.latestLatitude !== null && trip.latestLongitude !== null ? {
                        latitude: Number(trip.latestLatitude),
                        longitude: Number(trip.latestLongitude),
                        accuracy: trip.gpsAccuracyMeters === null ? null : Number(trip.gpsAccuracyMeters),
                        updatedAt: trip.gpsUpdatedAt?.toISOString() ?? null,
                        destinationFenceEnteredAt: trip.destinationGeofenceEnteredAt?.toISOString() ?? null,
                      } : null}
                      destination={trip.destinationLatitude !== null && trip.destinationLongitude !== null ? { latitude: Number(trip.destinationLatitude), longitude: Number(trip.destinationLongitude) } : null}
                    /> : null}
                    <div className="space-y-2">
                      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Goods on waybill</p>
                      <ul className="grid gap-2 sm:grid-cols-2">
                        {trip.cargoItems.map((item) => <li key={item.id} className="rounded-md border p-3"><p className="font-medium">{item.goodsName}</p><p className="text-sm text-muted-foreground">{item.quantity ? `${number(item.quantity, 3)} ${item.quantityUnit || "units"}` : ""}{item.quantity && item.weightKg ? " · " : ""}{item.weightKg ? `${number(item.weightKg, 3)} kg` : ""}</p></li>)}
                      </ul>
                    </div>
                    {trip.notes ? <p className="text-sm text-muted-foreground">{trip.notes}</p> : null}
                    {trip.status === "IN_TRANSIT" && (canManage || (driverOnly && trip.driver.id === driver?.id)) ? (
                      <form action={completeFleetTripAction} className="grid gap-3 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
                        <input type="hidden" name="tripId" value={trip.id} />
                        <div className="space-y-2"><Label htmlFor={`arrived-${trip.id}`}>Arrival date and time ({tenant.organization.timezone || "UTC"})</Label><Input id={`arrived-${trip.id}`} name="arrivedAt" type="datetime-local" defaultValue={nowInput} required /></div>
                        <div className="space-y-2"><Label htmlFor={`odometer-end-${trip.id}`}>Ending odometer (km)</Label><Input id={`odometer-end-${trip.id}`} name="odometerEndKm" type="number" min={trip.odometerStartKm} step="1" required /></div>
                        <div className="space-y-2"><Label htmlFor={`fuel-left-${trip.id}`}>Fuel left (litres)</Label><Input id={`fuel-left-${trip.id}`} name="fuelRemainingLiters" type="number" min="0" step="0.001" required /></div>
                        <Button type="submit">Complete trip</Button>
                      </form>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
