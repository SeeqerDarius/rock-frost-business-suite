import { redirect } from "next/navigation";

export default function FleetTrucksPage() {
  redirect("/app/fleet/vehicles?category=TRUCK");
}
