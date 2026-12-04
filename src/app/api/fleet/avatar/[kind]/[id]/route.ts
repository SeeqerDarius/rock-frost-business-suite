import { NextResponse } from "next/server";
import { getCurrentTenant } from "@/lib/tenant";
import { canAccessModule, hasPermission, PERMISSIONS } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { parseFleetMaintenancePhoto } from "@/lib/fleet-maintenance-photo";

export async function GET(_request: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const tenant = await getCurrentTenant();
  if (!tenant || !canAccessModule(tenant, "fleet")) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { kind, id } = await params;
  if (kind !== "driver" && kind !== "vehicle") return NextResponse.json({ error: "Not found" }, { status: 404 });
  const canManage = hasPermission(tenant, PERMISSIONS.FLEET_VIEW) || hasPermission(tenant, PERMISSIONS.FLEET_VEHICLES_MANAGE) || hasPermission(tenant, PERMISSIONS.FLEET_DRIVERS_MANAGE);
  let assetId: string | null = null;
  if (kind === "driver") {
    const driver = await db.fleetDriver.findFirst({ where: { id, organizationId: tenant.organizationId }, select: { avatarFileAssetId: true, userId: true } });
    if (!driver || (!canManage && driver.userId !== tenant.userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    assetId = driver.avatarFileAssetId;
  } else {
    const vehicle = await db.fleetVehicle.findFirst({ where: { id, organizationId: tenant.organizationId }, select: { avatarFileAssetId: true, assignedDriver: { select: { userId: true } }, owner: { select: { userId: true } } } });
    const selfAssigned = vehicle?.assignedDriver?.userId === tenant.userId || vehicle?.owner?.userId === tenant.userId;
    if (!vehicle || (!canManage && !selfAssigned)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    assetId = vehicle.avatarFileAssetId;
  }
  if (!assetId) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const asset = await db.fileAsset.findFirst({ where: { id: assetId, organizationId: tenant.organizationId, metadata: { path: ["purpose"], equals: `fleet-${kind}-avatar` } }, select: { url: true, updatedAt: true } });
  const image = asset?.url ? parseFleetMaintenancePhoto(asset.url) : null;
  if (!asset || !image) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(image.bytes, { headers: { "Content-Type": image.type, "Cache-Control": "private, no-cache", "Last-Modified": asset.updatedAt.toUTCString(), "X-Content-Type-Options": "nosniff" } });
}
