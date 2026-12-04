import FleetVehiclesPage from "./fleet-vehicles-page";

export default async function FleetCarsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string; category?: string }>;
}) {
  return FleetVehiclesPage({ searchParams });
}
