import FleetVehiclesPage from "../vehicles/fleet-vehicles-page";

export default function FleetTrucksPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  return FleetVehiclesPage({ searchParams, categoryOverride: "TRUCK" });
}
