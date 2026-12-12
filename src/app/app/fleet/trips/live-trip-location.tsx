"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadFleetMaps } from "./trip-map-picker";

type Coordinates = { latitude: number; longitude: number };
type LivePosition = Coordinates & { accuracy: number | null; updatedAt: string | null; destinationFenceEnteredAt: string | null };

function TripPositionMap({ position, destination }: { position: Coordinates; destination: Coordinates | null }) {
  const element = useRef<HTMLDivElement>(null);
  const mapRef = useRef<{ setCenter: (point: { lat: number; lng: number }) => void } | null>(null);
  const markerRef = useRef<{ setPosition: (point: { lat: number; lng: number }) => void; setMap: (map: unknown) => void } | null>(null);
  const positionRef = useRef({ lat: position.latitude, lng: position.longitude });
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const latitude = position.latitude;
  const longitude = position.longitude;
  const destinationLatitude = destination?.latitude ?? null;
  const destinationLongitude = destination?.longitude ?? null;
  useEffect(() => {
    if (!key || !element.current) return;
    let cancelled = false;
    void loadFleetMaps(key).then(async () => {
      if (cancelled || !window.google?.maps) return;
      const maps = window.google.maps as unknown as { importLibrary: (name: string) => Promise<Record<string, unknown>> };
      const library = await maps.importLibrary("maps") as unknown as {
        Map: new (element: HTMLElement, options: object) => { setCenter: (point: { lat: number; lng: number }) => void };
        Marker: new (options: object) => { setPosition: (point: { lat: number; lng: number }) => void; setMap: (map: unknown) => void };
        Circle: new (options: object) => unknown;
      };
      if (cancelled || !element.current) return;
      const current = positionRef.current;
      const map = new library.Map(element.current, { center: current, zoom: 14, mapTypeControl: false, streetViewControl: false, fullscreenControl: true });
      mapRef.current = map;
      const marker = new library.Marker({ map, position: current, title: "Latest shared device location" });
      markerRef.current = marker;
      if (destinationLatitude !== null && destinationLongitude !== null) new library.Circle({ map, center: { lat: destinationLatitude, lng: destinationLongitude }, radius: 300, strokeColor: "#2563eb", strokeOpacity: 0.8, strokeWeight: 2, fillColor: "#3b82f6", fillOpacity: 0.12 });
    }).catch(() => undefined);
    return () => { cancelled = true; markerRef.current?.setMap(null); markerRef.current = null; mapRef.current = null; };
  }, [key, destinationLatitude, destinationLongitude]);

  useEffect(() => {
    const point = { lat: latitude, lng: longitude };
    positionRef.current = point;
    markerRef.current?.setPosition(point);
    mapRef.current?.setCenter(point);
  }, [latitude, longitude]);
  if (!key) return <p className="text-sm text-muted-foreground">The latest GPS point is being received, but its map view needs the Google Maps key to be configured.</p>;
  return <div ref={element} className="h-64 w-full rounded-lg border" role="application" aria-label="Live truck location map" />;
}

export function LiveTripLocationPanel({ tripId, canShare, initialPosition, destination }: {
  tripId: string;
  canShare: boolean;
  initialPosition: LivePosition | null;
  destination: Coordinates | null;
}) {
  const [position, setPosition] = useState<LivePosition | null>(initialPosition);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState<number | null>(null);
  const watchId = useRef<number | null>(null);
  const lastUploadAt = useRef(0);
  const uploading = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/fleet/trips/location?tripId=${encodeURIComponent(tripId)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as { latitude: string | number | null; longitude: string | number | null; accuracy: string | number | null; updatedAt: string | null; destinationFenceEnteredAt: string | null };
      if (data.latitude === null || data.longitude === null) { setPosition(null); return; }
      setPosition({ latitude: Number(data.latitude), longitude: Number(data.longitude), accuracy: data.accuracy === null ? null : Number(data.accuracy), updatedAt: data.updatedAt, destinationFenceEnteredAt: data.destinationFenceEnteredAt });
    } catch { /* Keep the last successful position visible while polling recovers. */ }
  }, [tripId]);

  useEffect(() => {
    if (canShare) return;
    const timer = window.setInterval(() => { void refresh(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [canShare, refresh]);

  useEffect(() => {
    const updateClock = () => setNow(Date.now());
    updateClock();
    const timer = window.setInterval(updateClock, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!canShare) return;
    const stopOnExit = () => {
      if (watchId.current === null) return;
      navigator.geolocation?.clearWatch(watchId.current);
      watchId.current = null;
      void fetch(`/api/fleet/trips/location?tripId=${encodeURIComponent(tripId)}`, { method: "DELETE", keepalive: true });
    };
    window.addEventListener("pagehide", stopOnExit);
    return () => { window.removeEventListener("pagehide", stopOnExit); stopOnExit(); };
  }, [canShare, tripId]);

  const startSharing = () => {
    setNotice("");
    if (!navigator.geolocation) { setNotice("This device does not support location sharing in its browser."); return; }
    setSharing(true);
    watchId.current = navigator.geolocation.watchPosition(async (point) => {
      const location = { latitude: point.coords.latitude, longitude: point.coords.longitude, accuracy: point.coords.accuracy };
      const now = Date.now();
      if (now - lastUploadAt.current < 10_000 || uploading.current) return;
      lastUploadAt.current = now;
      uploading.current = true;
      try {
        const response = await fetch("/api/fleet/trips/location", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tripId, latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy }) });
        if (!response.ok) throw new Error("The location update was not accepted.");
        const result = await response.json() as { updatedAt: string; destinationFenceEnteredAt: string | null };
        setPosition({ ...location, updatedAt: result.updatedAt, destinationFenceEnteredAt: result.destinationFenceEnteredAt });
        setNotice("");
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "Could not share this location.");
      } finally {
        uploading.current = false;
      }
    }, (error) => {
      setSharing(false);
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      setNotice(error.code === error.PERMISSION_DENIED ? "Location access was declined. Allow location access in your browser, then try again." : "The device could not read its current location. Check GPS and retry.");
    }, { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 });
  };

  const stopSharing = async () => {
    if (watchId.current !== null) navigator.geolocation?.clearWatch(watchId.current);
    watchId.current = null;
    setSharing(false);
    setPosition(null);
    setNotice("Location sharing stopped. The latest exact location was cleared.");
    try { await fetch(`/api/fleet/trips/location?tripId=${encodeURIComponent(tripId)}`, { method: "DELETE" }); }
    catch { setNotice("Sharing stopped on this device. The server could not clear the last point yet."); }
  };

  const formattedUpdate = position?.updatedAt ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(position.updatedAt)) : null;
  const stale = Boolean(now && position?.updatedAt && now - new Date(position.updatedAt).getTime() > 90_000);
  return <section className="space-y-3 rounded-lg border bg-muted/10 p-4" aria-label="Trip GPS location">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="font-medium">Live trip location</h3>
        {position && formattedUpdate ? <p className="text-sm text-muted-foreground">{stale ? "Last known position" : "Live update"}: {formattedUpdate}{stale ? " · stale" : ""}{position.accuracy !== null ? ` · GPS accuracy about ${Math.round(position.accuracy)} m` : ""}</p> : <p className="text-sm text-muted-foreground">No location is being shared for this trip.</p>}
      </div>
      {canShare ? sharing
        ? <button type="button" onClick={() => void stopSharing()} className="rounded-md border px-3 py-2 text-sm">Stop sharing</button>
        : <button type="button" onClick={startSharing} className="rounded-md border px-3 py-2 text-sm">Share my live location</button>
        : null}
    </div>
    {canShare ? <p className="text-xs text-muted-foreground">Sharing is optional and starts only after you allow this device to share its location. RFG keeps only the latest point, stops recording when you stop sharing or complete the trip, and does not promise background updates when this page or browser is closed.</p> : null}
    {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
    {position ? <>
      <TripPositionMap position={position} destination={destination} />
      {!position.destinationFenceEnteredAt && destination ? <p className="text-sm text-muted-foreground">Destination geofence: entry is marked when a shared GPS point comes within 300 m of the selected destination.</p> : null}
      {position.destinationFenceEnteredAt ? <p className="rounded-md bg-emerald-500/10 p-3 text-sm text-emerald-800">Destination geofence reached at {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(position.destinationFenceEnteredAt))}. This marks proximity only; complete the trip with the actual arrival, odometer, and fuel readings.</p> : null}
      <a className="text-sm text-primary underline" href={`https://www.google.com/maps/search/?api=1&query=${position.latitude},${position.longitude}`} target="_blank" rel="noreferrer">Open latest position in Google Maps</a>
    </> : null}
  </section>;
}
