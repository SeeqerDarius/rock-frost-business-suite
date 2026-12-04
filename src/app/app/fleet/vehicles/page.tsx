import { redirect } from "next/navigation";
import FleetVehiclesPage from "./fleet-vehicles-page";

export default async function FleetCarsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string; category?: string }>;
}) {
  const params = await searchParams;
  if (params.category === "TRUCK") redirect("/app/fleet/trucks");
  return FleetVehiclesPage({ searchParams });
}
