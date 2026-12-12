"use client";

import { useCallback, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TripMapPicker } from "./trip-map-picker";

type VehicleOption = { id: string; plateNumber: string; assetTag: string; type: string | null };
type DriverOption = { id: string; name: string };

function organizationWallTimeToDate(value: string, timeZone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (instant: Date) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(instant);
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    return Math.round((Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - instant.getTime()) / 60_000);
  };
  let result = new Date(guess - offsetAt(new Date(guess)) * 60_000);
  result = new Date(guess - offsetAt(result) * 60_000);
  return result;
}

export function TripEntryForm({
  action,
  vehicles,
  drivers,
  managerEntry,
  timezone,
  defaultDepartedAt,
  mapsConfigured,
}: {
  action: (formData: FormData) => void | Promise<void>;
  vehicles: VehicleOption[];
  drivers: DriverOption[];
  managerEntry: boolean;
  timezone: string;
  defaultDepartedAt: string;
  mapsConfigured: boolean;
}) {
  const [cargoLines, setCargoLines] = useState([0]);
  const [fuelPurchased, setFuelPurchased] = useState(false);
  const [route, setRoute] = useState<{ distanceKm: number; durationMin: number } | null>(null);
  const [startingOdometer, setStartingOdometer] = useState("");
  const [departedAt, setDepartedAt] = useState(defaultDepartedAt);
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [originPoint, setOriginPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [destinationPoint, setDestinationPoint] = useState<{ lat: number; lng: number } | null>(null);
  const onRoute = useCallback((estimate: { distanceKm: number; durationMin: number } | null) => setRoute(estimate), []);
  const onLocation = useCallback(({ kind, address, point }: { kind: "origin" | "destination"; address?: string; point: { lat: number; lng: number } }) => {
    const display = address?.slice(0, 160) || `Coordinates ${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
    if (kind === "origin") { setOrigin(display); setOriginPoint(point); }
    else { setDestination(display); setDestinationPoint(point); }
  }, []);
  const estimatedArrivalDate = route && departedAt ? organizationWallTimeToDate(departedAt, timezone) : null;
  const estimatedArrival = route && estimatedArrivalDate ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(estimatedArrivalDate.getTime() + route.durationMin * 60_000)) : null;
  return (
    <form action={action} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="waybillNumber">Waybill number</Label>
          <Input id="waybillNumber" name="waybillNumber" maxLength={80} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="vehicleId">Vehicle</Label>
          <select id="vehicleId" name="vehicleId" required className="h-10 w-full rounded-md border bg-background px-3 text-sm" defaultValue="">
            <option value="" disabled>Select vehicle</option>
            {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plateNumber} · {vehicle.type || vehicle.assetTag}</option>)}
          </select>
        </div>
        {managerEntry ? (
          <div className="space-y-2">
            <Label htmlFor="driverId">Driver</Label>
            <select id="driverId" name="driverId" required className="h-10 w-full rounded-md border bg-background px-3 text-sm" defaultValue="">
              <option value="" disabled>Select driver</option>
              {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
            </select>
          </div>
        ) : null}
        <div className="space-y-2">
          <Label htmlFor="origin">From</Label>
          <Input id="origin" name="origin" value={origin} onChange={(event) => { setOrigin(event.target.value); setOriginPoint(null); }} placeholder={mapsConfigured ? "Choose a departure in location search below" : "Enter departure location"} readOnly={mapsConfigured} maxLength={160} required />
          <input type="hidden" name="originLatitude" value={originPoint?.lat ?? ""} />
          <input type="hidden" name="originLongitude" value={originPoint?.lng ?? ""} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="destination">To</Label>
          <Input id="destination" name="destination" value={destination} onChange={(event) => { setDestination(event.target.value); setDestinationPoint(null); }} placeholder={mapsConfigured ? "Choose a destination in location search below" : "Enter destination location"} readOnly={mapsConfigured} maxLength={160} required />
          <input type="hidden" name="destinationLatitude" value={destinationPoint?.lat ?? ""} />
          <input type="hidden" name="destinationLongitude" value={destinationPoint?.lng ?? ""} />
        </div>
        <div className="sm:col-span-2"><TripMapPicker onRoute={onRoute} onLocation={onLocation} /></div>
        <div className="space-y-2">
          <Label htmlFor="departedAt">Departure date and time ({timezone})</Label>
          <Input id="departedAt" name="departedAt" type="datetime-local" value={departedAt} onChange={(event) => setDepartedAt(event.target.value)} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor="odometerStartKm">Starting odometer (km)</Label>
          <Input id="odometerStartKm" name="odometerStartKm" type="number" min="0" step="1" value={startingOdometer} onChange={(event) => setStartingOdometer(event.target.value)} required />
        </div>
        {route ? <div className="sm:col-span-2 rounded-lg border bg-muted/30 p-3 text-sm"><p><strong>Google Maps route estimate:</strong> {route.distanceKm.toFixed(1)} km, about {route.durationMin} minutes{estimatedArrival ? `, ETA around ${estimatedArrival} (${timezone})` : ""}.</p><p className="text-muted-foreground">Projected ending odometer: {startingOdometer && Number.isFinite(Number(startingOdometer)) ? `${(Number(startingOdometer) + route.distanceKm).toFixed(0)} km` : "Enter the starting odometer to calculate"}. Estimate is shown for planning only and is not saved. The driver records the actual odometer on arrival.</p></div> : null}
      </div>

      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Goods on this waybill</legend>
        {cargoLines.map((line) => (
          <div key={line} className="grid gap-3 rounded-md border p-3 sm:grid-cols-[1.4fr_1fr_1fr_1fr_auto]">
            <div className="space-y-2">
              <Label htmlFor={`cargo-${line}-goodsName`}>Goods</Label>
              <Input id={`cargo-${line}-goodsName`} name={`cargo[${line}][goodsName]`} placeholder="Fertilizer, cement, grain" required={line === cargoLines[0]} maxLength={160} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`cargo-${line}-quantity`}>Quantity</Label>
              <Input id={`cargo-${line}-quantity`} name={`cargo[${line}][quantity]`} type="number" min="0.001" step="0.001" placeholder="Optional" />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`cargo-${line}-quantityUnit`}>Quantity unit</Label>
              <Input id={`cargo-${line}-quantityUnit`} name={`cargo[${line}][quantityUnit]`} placeholder="bags, pallets" maxLength={40} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`cargo-${line}-weightKg`}>Weight (kg)</Label>
              <Input id={`cargo-${line}-weightKg`} name={`cargo[${line}][weightKg]`} type="number" min="0.001" step="0.001" placeholder="Optional" />
            </div>
            <div className="flex items-end">
              {cargoLines.length > 1 ? <Button type="button" variant="ghost" size="icon" aria-label="Remove cargo line" onClick={() => setCargoLines((lines) => lines.filter((value) => value !== line))}><Trash2 aria-hidden="true" /></Button> : null}
            </div>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" disabled={cargoLines.length >= 20} onClick={() => setCargoLines((lines) => [...lines, Math.max(...lines) + 1])}><Plus aria-hidden="true" /> Add goods line</Button>
        <p className="text-xs text-muted-foreground">Each line needs a goods description and either a quantity, a weight, or both.</p>
      </fieldset>

      <fieldset className="space-y-3 rounded-lg border p-4">
        <legend className="px-1 text-sm font-medium">Fuel at departure</legend>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="fuelType">Fuel type</Label>
            <select id="fuelType" name="fuelType" required className="h-10 w-full rounded-md border bg-background px-3 text-sm" defaultValue="DIESEL"><option value="DIESEL">Diesel</option><option value="PETROL">Petrol</option><option value="LPG">LPG</option><option value="OTHER">Other</option></select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="fuelOpeningLiters">Fuel in tank (litres)</Label>
            <Input id="fuelOpeningLiters" name="fuelOpeningLiters" type="number" min="0" step="0.001" required />
          </div>
          <div className="flex items-center gap-2 pt-7">
            <input id="fuelPurchased" type="checkbox" checked={fuelPurchased} onChange={(event) => setFuelPurchased(event.target.checked)} className="size-4 accent-primary" />
            <Label htmlFor="fuelPurchased">Fuel purchased for this trip</Label>
          </div>
          {fuelPurchased ? <>
            <div className="space-y-2"><Label htmlFor="fuelPurchasedLiters">Litres purchased</Label><Input id="fuelPurchasedLiters" name="fuelPurchasedLiters" type="number" min="0.001" step="0.001" required /></div>
            <div className="space-y-2"><Label htmlFor="fuelPurchaseAmount">Total fuel cost</Label><Input id="fuelPurchaseAmount" name="fuelPurchaseAmount" type="number" min="0.01" step="0.01" required /></div>
            <div className="space-y-2"><Label htmlFor="fuelStation">Fuel station</Label><Input id="fuelStation" name="fuelStation" maxLength={160} /></div>
          </> : null}
        </div>
      </fieldset>

      <div className="space-y-2">
        <Label htmlFor="notes">Trip notes</Label>
        <textarea id="notes" name="notes" maxLength={2000} rows={3} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
      </div>
      <Button type="submit" disabled={vehicles.length === 0 || (managerEntry && drivers.length === 0)}>Start trip and save waybill</Button>
    </form>
  );
}
