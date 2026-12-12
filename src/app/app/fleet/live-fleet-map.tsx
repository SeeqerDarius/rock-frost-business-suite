"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadFleetMaps } from "./trips/trip-map-picker";

export type FleetLiveDriver = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  updatedAt: string;
  vehicles: string[];
};

export function FleetLiveMap({ drivers, title = "Current driver location" }: { drivers: FleetLiveDriver[]; title?: string }) {
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<{ fitBounds: (bounds: unknown) => void } | null>(null);
  const markersRef = useRef<Array<{ setMap: (map: unknown) => void }>>([]);
  const [mapReady, setMapReady] = useState(false);
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

  useEffect(() => {
    if (!key || !mapElement.current) return;
    let cancelled = false;
    void loadFleetMaps(key).then(async () => {
      if (cancelled || !window.google?.maps || !mapElement.current) return;
      const maps = window.google.maps as unknown as { importLibrary: (name: string) => Promise<Record<string, unknown>> };
      const library = await maps.importLibrary("maps") as unknown as {
        Map: new (element: HTMLElement, options: object) => { fitBounds: (bounds: unknown) => void };
      };
      if (cancelled || !mapElement.current) return;
      mapRef.current = new library.Map(mapElement.current, { center: { lat: 0, lng: 0 }, zoom: 2, mapTypeControl: false, streetViewControl: false, fullscreenControl: true });
      setMapReady(true);
    }).catch(() => undefined);
    return () => { cancelled = true; markersRef.current.forEach((marker) => marker.setMap(null)); markersRef.current = []; mapRef.current = null; };
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    if (!key || !mapReady || !window.google?.maps || !mapRef.current) return;
    const maps = window.google.maps as unknown as { importLibrary: (name: string) => Promise<Record<string, unknown>> };
    void maps.importLibrary("maps").then((library) => {
      if (cancelled || !mapRef.current) return;
      const mapLibrary = library as unknown as {
        Marker: new (options: object) => { setMap: (map: unknown) => void };
        LatLngBounds: new () => { extend: (point: { lat: number; lng: number }) => void };
      };
      markersRef.current.forEach((marker) => marker.setMap(null));
      markersRef.current = [];
      if (drivers.length === 0) return;
      const bounds = new mapLibrary.LatLngBounds();
      for (const driver of drivers) {
        const position = { lat: driver.latitude, lng: driver.longitude };
        bounds.extend(position);
        markersRef.current.push(new mapLibrary.Marker({ map: mapRef.current, position, title: `${driver.name}${driver.vehicles.length ? ` · ${driver.vehicles.join(", ")}` : ""}` }));
      }
      mapRef.current.fitBounds(bounds);
    });
    return () => { cancelled = true; };
  }, [drivers, key, mapReady]);

  return <section className="space-y-3" aria-label={title}>
    <div>
      <h3 className="font-medium">{title}</h3>
      <p className="text-sm text-muted-foreground">{drivers.length ? `${drivers.length} driver${drivers.length === 1 ? "" : "s"} sharing location. Positions older than two minutes are hidden.` : "No drivers are currently sharing a recent location."}</p>
    </div>
    {key ? <div ref={mapElement} className="h-96 w-full rounded-lg border filter grayscale-[35%]" role="application" aria-label={title} /> : <p className="rounded-lg border bg-muted/20 p-4 text-sm text-muted-foreground">The Google Maps key is not configured, so the map cannot load yet.</p>}
    {drivers.length ? <ul className="grid gap-2 sm:grid-cols-2">
      {drivers.map((driver) => <li key={driver.id} className="rounded-md border p-3 text-sm">
        <p className="font-medium">{driver.name}{driver.vehicles.length ? ` · ${driver.vehicles.join(", ")}` : ""}</p>
        <p className="text-muted-foreground">Updated {new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(new Date(driver.updatedAt))}{driver.accuracy === null ? "" : ` · accuracy about ${Math.round(driver.accuracy)} m`}</p>
        <a className="text-primary underline" href={`https://www.google.com/maps/search/?api=1&query=${driver.latitude},${driver.longitude}`} target="_blank" rel="noreferrer">Open in Maps</a>
      </li>)}
    </ul> : null}
  </section>;
}

export function LiveFleetDriversMap() {
  const [drivers, setDrivers] = useState<FleetLiveDriver[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch("/api/fleet/location", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { drivers: FleetLiveDriver[] };
        if (active) setDrivers(body.drivers);
      } catch { /* Keep the last successful map snapshot while polling recovers. */ }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  return <FleetLiveMap drivers={drivers} title="Live driver map" />;
}

const LOCATION_CONSENT_KEY = "rf-fleet-live-location-consent-v1";

export function DriverLiveLocation() {
  const [sharing, setSharing] = useState(false);
  const [message, setMessage] = useState("Location sharing is off.");
  const [driver, setDriver] = useState<FleetLiveDriver | null>(null);
  const watchId = useRef<number | null>(null);
  const lastPosition = useRef<{ latitude: number; longitude: number; accuracy: number | null } | null>(null);
  const heartbeatId = useRef<number | null>(null);
  const enabled = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

  const publishPosition = useCallback(async (point: { latitude: number; longitude: number; accuracy: number | null }) => {
    try {
      const response = await fetch("/api/fleet/location", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(point) });
      if (!response.ok) throw new Error("Location update was rejected.");
      setDriver({ id: "self", name: "Your device", latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracy, updatedAt: new Date().toISOString(), vehicles: [] });
    } catch {
      setMessage("Could not update your location. Check your connection and try again.");
    }
  }, []);

  const beginSharing = useCallback(() => {
    if (!navigator.geolocation) {
      setMessage("This device or browser does not provide GPS location.");
      return;
    }
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = navigator.geolocation.watchPosition((position) => {
      setSharing(true);
      setMessage("Sharing your current location with authorized Fleet managers.");
      const point = { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
      lastPosition.current = point;
      if (heartbeatId.current === null) {
        void publishPosition(point);
        heartbeatId.current = window.setInterval(() => {
          if (lastPosition.current) void publishPosition(lastPosition.current);
        }, 10_000);
      }
    }, (error) => {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      if (heartbeatId.current !== null) window.clearInterval(heartbeatId.current);
      heartbeatId.current = null;
      lastPosition.current = null;
      setSharing(false);
      void fetch("/api/fleet/location", { method: "DELETE", keepalive: true }).catch(() => undefined);
      if (error.code === error.PERMISSION_DENIED) {
        try { window.localStorage.removeItem(LOCATION_CONSENT_KEY); } catch { /* Sharing is still stopped for this session. */ }
      }
      setMessage(error.code === error.PERMISSION_DENIED ? "Location permission is blocked. Allow location access in your browser settings, then try again." : "Waiting for a GPS position. Check device location settings and try again.");
    }, { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 });
    setSharing(true);
    setMessage("Waiting for a GPS position from this device…");
  }, [publishPosition]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch("/api/fleet/location?scope=self", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { drivers: FleetLiveDriver[] };
        if (active) setDriver(body.drivers[0] ?? null);
      } catch { /* The location panel remains usable while the network recovers. */ }
    };
    void refresh();
    let consented = false;
    try { consented = window.localStorage.getItem(LOCATION_CONSENT_KEY) === "yes"; } catch { /* Fall back to explicit per-session sharing. */ }
    if (consented && navigator.permissions?.query) {
      void navigator.permissions.query({ name: "geolocation" }).then((permission) => {
        if (active && permission.state === "granted") beginSharing();
      }).catch(() => undefined);
    }
    return () => {
      active = false;
      if (heartbeatId.current !== null) window.clearInterval(heartbeatId.current);
      if (watchId.current !== null) {
        navigator.geolocation.clearWatch(watchId.current);
        void fetch("/api/fleet/location", { method: "DELETE", keepalive: true }).catch(() => undefined);
      }
    };
  }, [beginSharing]);

  const startSharing = () => {
    try { window.localStorage.setItem(LOCATION_CONSENT_KEY, "yes"); } catch { /* The current session can still share after the explicit click. */ }
    beginSharing();
  };

  const stopSharing = async () => {
    if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    if (heartbeatId.current !== null) window.clearInterval(heartbeatId.current);
    heartbeatId.current = null;
    lastPosition.current = null;
    setSharing(false);
    window.localStorage.removeItem(LOCATION_CONSENT_KEY);
    setMessage("Location sharing is off.");
    setDriver(null);
    try { await fetch("/api/fleet/location", { method: "DELETE" }); } catch { /* Server retention will clear an unreachable stale point. */ }
  };

  const mapDriver = driver && driver.updatedAt ? [{ ...driver, updatedAt: driver.updatedAt }] : [];
  return <section className="space-y-3 rounded-lg border p-4" aria-label="Driver location sharing">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="font-semibold">Your live location</h2>
        <p className="text-sm text-muted-foreground">{message}</p>
        <p className="mt-1 max-w-3xl text-xs text-muted-foreground">While you are signed in and Fleet is open, your device sends its latest GPS position to your organization so authorized Fleet managers can see it on their map. Your browser controls precise location access. Stop sharing or leave Fleet to stop updates; background browser suspension can interrupt them.</p>
      </div>
      {sharing ? <button className="rounded-md border px-3 py-2 text-sm font-medium" type="button" onClick={() => void stopSharing()}>Stop sharing</button> : <button className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground" type="button" onClick={startSharing}>Enable live location</button>}
    </div>
    {enabled ? <FleetLiveMap drivers={mapDriver} title="Your device on the map" /> : <p className="rounded-md border bg-muted/20 p-3 text-sm text-muted-foreground">Google Maps is not configured for this workspace yet. GPS sharing can still be enabled, and Fleet managers will see your coordinates when their map is configured.</p>}
  </section>;
}
