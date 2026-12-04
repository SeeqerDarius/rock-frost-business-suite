"use client";

import { useEffect, useRef, useState } from "react";

type Point = { lat: number; lng: number };
type RouteEstimate = { distanceKm: number; durationMin: number };

declare global {
  interface Window {
    // The Maps JavaScript API is loaded on demand and is not bundled with this app.
    google?: { maps?: Record<string, unknown> };
  }
}

let mapsLoader: Promise<void> | null = null;
function loadMaps(key: string) {
  if (!mapsLoader) {
    mapsLoader = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>("script[data-rock-frost-maps]");
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("Google Maps could not be loaded.")), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.dataset.rockFrostMaps = "true";
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async`;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Google Maps could not be loaded."));
      document.head.append(script);
    });
  }
  return mapsLoader;
}

export function TripMapPicker({ onRoute }: {
  onRoute: (route: RouteEstimate | null) => void;
}) {
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<{ map: { addListener: (event: string, cb: (event: { latLng: { lat: () => number; lng: () => number } }) => void) => void; fitBounds?: (bounds: unknown) => void }; markers: Array<{ setMap: (map: unknown) => void }>; line?: { setMap: (map: unknown) => void } } | null>(null);
  const [origin, setOrigin] = useState<Point | null>(null);
  const [destination, setDestination] = useState<Point | null>(null);
  const [selecting, setSelecting] = useState<"origin" | "destination">("origin");
  const selectingRef = useRef<"origin" | "destination">("origin");
  const [error, setError] = useState("");
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

  useEffect(() => {
    if (!key || !mapElement.current) return;
    let cancelled = false;
    void loadMaps(key).then(async () => {
      if (cancelled || !window.google?.maps) return;
      const maps = window.google.maps as unknown as {
        importLibrary: (name: string) => Promise<Record<string, new (...args: never[]) => never>>;
        Map: new (element: HTMLElement, options: object) => { addListener: (event: string, cb: (event: { latLng: { lat: () => number; lng: () => number } }) => void) => void; fitBounds: (bounds: unknown) => void };
      };
      const library = await maps.importLibrary("maps") as unknown as { Map: typeof maps.Map; Marker: new (options: object) => { setMap: (map: unknown) => void }; Polyline: new (options: object) => { setMap: (map: unknown) => void }; LatLngBounds: new () => { extend: (point: Point) => void } };
      const map = new library.Map(mapElement.current!, { center: { lat: 0, lng: 0 }, zoom: 2, mapTypeControl: false, streetViewControl: false, fullscreenControl: true });
      mapRef.current = { map, markers: [] };
      map.addListener("click", (event) => {
        const point = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        if (selectingRef.current === "origin") setOrigin(point);
        else setDestination(point);
      });
      void library;
    }).catch(() => setError("Google Maps could not load. Check the Maps key and enabled APIs."));
    return () => { cancelled = true; };
  }, [key]);

  useEffect(() => { selectingRef.current = selecting; }, [selecting]);

  useEffect(() => {
    let cancelled = false;
    if (!window.google?.maps || !mapRef.current) return;
    const maps = window.google.maps as unknown as { importLibrary: (name: string) => Promise<Record<string, unknown>> };
    void maps.importLibrary("maps").then((library) => {
      if (cancelled || !mapRef.current) return;
      const MapLibrary = library as unknown as { Marker: new (options: object) => { setMap: (map: unknown) => void }; LatLngBounds: new () => { extend: (point: Point) => void } };
      mapRef.current.markers.forEach((marker) => marker.setMap(null));
      mapRef.current.markers = [];
      if (origin) mapRef.current.markers.push(new MapLibrary.Marker({ map: mapRef.current.map, position: origin, label: "A" }));
      if (destination) mapRef.current.markers.push(new MapLibrary.Marker({ map: mapRef.current.map, position: destination, label: "B" }));
      if (origin && destination) {
        const bounds = new MapLibrary.LatLngBounds(); bounds.extend(origin); bounds.extend(destination); mapRef.current.map.fitBounds?.(bounds);
      }
    });
    return () => { cancelled = true; };
  }, [origin, destination, key]);

  useEffect(() => {
    let cancelled = false;
    if (!origin || !destination || !key || !window.google?.maps) { onRoute(null); return; }
    const maps = window.google.maps as unknown as { importLibrary: (name: string) => Promise<Record<string, unknown>> };
    void maps.importLibrary("routes").then(async (library) => {
      if (cancelled) return;
      const Route = library.Route as {
        computeRoutes: (request: object) => Promise<{
          routes?: Array<{
            distanceMeters?: number;
            durationMillis?: number;
            path?: Point[];
            createPolylines?: () => Array<{ setMap: (map: unknown) => void }>;
          }>;
        }>;
      };
      const result = await Route.computeRoutes({ origin, destination, travelMode: "DRIVING", routingPreference: "TRAFFIC_UNAWARE", fields: ["path", "distanceMeters", "durationMillis", "viewport"] });
      if (cancelled) return;
      const route = result.routes?.[0];
      if (!route?.distanceMeters || !route.durationMillis) { onRoute(null); return; }
      const mapState = mapRef.current;
      if (mapState) {
        mapState.line?.setMap(null);
        const polylines = route.createPolylines?.() ?? [];
        polylines.forEach((line) => line.setMap(mapState.map));
        mapState.line = polylines[0];
      }
      onRoute({ distanceKm: route.distanceMeters / 1000, durationMin: Math.max(1, Math.round(route.durationMillis / 60_000)) });
    }).catch(() => { if (!cancelled) { setError("Could not calculate this route. Select road-accessible locations and try again."); onRoute(null); } });
    return () => { cancelled = true; };
  }, [origin, destination, key, onRoute]);

  if (!key) return <div className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">Map picking and live route estimates will be available when a restricted Google Maps browser key is configured for this app.</div>;
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <button type="button" onClick={() => setSelecting("origin")} aria-pressed={selecting === "origin"} className={`rounded-md border px-3 py-2 ${selecting === "origin" ? "border-primary bg-primary/10" : ""}`}>Mark departure on map</button>
      <button type="button" onClick={() => setSelecting("destination")} aria-pressed={selecting === "destination"} className={`rounded-md border px-3 py-2 ${selecting === "destination" ? "border-primary bg-primary/10" : ""}`}>Mark destination on map</button>
      <span className="text-muted-foreground">Click the map to place the selected marker.</span>
    </div>
    <div ref={mapElement} className="h-80 w-full rounded-lg border" role="application" aria-label="Trip route map" />
    {error ? <p role="status" className="text-sm text-destructive">{error}</p> : null}
  </div>;
}
