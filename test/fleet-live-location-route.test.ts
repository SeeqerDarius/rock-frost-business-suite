import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetCurrentTenant = vi.fn();
const mockDb = {
  fleetDriver: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  fleetTrip: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(),
};

vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/tenant", () => ({ getCurrentTenant: mockGetCurrentTenant }));
vi.mock("@/lib/auth/permissions", () => ({
  PERMISSIONS: { FLEET_VIEW: "fleet.view", FLEET_DRIVERS_MANAGE: "fleet.drivers.manage", FLEET_DRIVER_SELF_SERVICE: "fleet.driver.self_service" },
  hasPermission: (tenant: { permissions: string[] }, permission: string) => tenant.permissions.includes(permission),
}));

const { DELETE, GET, POST } = await import("@/app/api/fleet/location/route");
const tenant = (permissions: string[]) => ({ organizationId: "org-a", userId: "user-a", permissions, accessibleModuleKeys: ["fleet"] });

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.$transaction.mockImplementation((operation: unknown) => typeof operation === "function"
    ? (operation as (tx: typeof mockDb) => unknown)(mockDb)
    : Promise.all(operation as Promise<unknown>[]));
  mockDb.fleetDriver.findMany.mockResolvedValue([]);
  mockDb.fleetTrip.findMany.mockResolvedValue([]);
});

describe("Fleet live driver location route", () => {
  it("requires an authenticated Fleet tenant", async () => {
    mockGetCurrentTenant.mockResolvedValueOnce(null);
    expect((await GET(new Request("https://app.test/api/fleet/location"))).status).toBe(401);
    mockGetCurrentTenant.mockResolvedValueOnce({ ...tenant(["fleet.view"]), accessibleModuleKeys: [] });
    expect((await GET(new Request("https://app.test/api/fleet/location"))).status).toBe(403);
  });

  it("returns organization-scoped recent driver positions to managers", async () => {
    mockGetCurrentTenant.mockResolvedValue(tenant(["fleet.view"]));
    mockDb.fleetDriver.findMany.mockResolvedValue([{
      id: "driver-1", name: "Driver One", currentLatitude: "5.6", currentLongitude: "-0.2", gpsAccuracyMeters: "8", gpsUpdatedAt: new Date(),
      assignedVehicles: [{ plateNumber: "GT 1234" }],
    }]);
    const response = await GET(new Request("https://app.test/api/fleet/location"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mockDb.fleetDriver.findMany.mock.calls[0]?.[0].where).toMatchObject({ organizationId: "org-a", userId: { not: null }, status: "ACTIVE" });
    expect(await response.json()).toMatchObject({ drivers: [{ id: "driver-1", latitude: 5.6, longitude: -0.2, vehicles: ["GT 1234"] }] });
  });

  it("limits a driver's own map query to their linked profile", async () => {
    mockGetCurrentTenant.mockResolvedValue(tenant(["fleet.driver.self_service"]));
    expect((await GET(new Request("https://app.test/api/fleet/location?scope=self"))).status).toBe(200);
    expect(mockDb.fleetDriver.findMany.mock.calls[0]?.[0].where).toMatchObject({ organizationId: "org-a", userId: "user-a" });
  });

  it("rejects writes without driver permission and validates GPS coordinates", async () => {
    mockGetCurrentTenant.mockResolvedValue(tenant(["fleet.view"]));
    expect((await POST(new Request("https://app.test/api/fleet/location", { method: "POST", body: JSON.stringify({ latitude: 0, longitude: 0 }) }))).status).toBe(403);
    mockGetCurrentTenant.mockResolvedValue(tenant(["fleet.driver.self_service"]));
    expect((await POST(new Request("https://app.test/api/fleet/location", { method: "POST", body: JSON.stringify({ latitude: 91, longitude: 0 }) }))).status).toBe(400);
    expect(mockDb.fleetDriver.update).not.toHaveBeenCalled();
  });

  it("stores a driver's latest device position and clears it on stop", async () => {
    mockGetCurrentTenant.mockResolvedValue(tenant(["fleet.driver.self_service"]));
    mockDb.fleetDriver.findFirst.mockResolvedValue({ id: "driver-1" });
    const saved = await POST(new Request("https://app.test/api/fleet/location", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ latitude: 5.6, longitude: -0.2, accuracy: 8 }),
    }));
    expect(saved.status).toBe(200);
    expect(mockDb.fleetDriver.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "driver-1" }, data: expect.objectContaining({ currentLatitude: 5.6, currentLongitude: -0.2, gpsAccuracyMeters: 8 }) }));
    const cleared = await DELETE();
    expect(cleared.status).toBe(200);
    expect(mockDb.fleetDriver.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "driver-1" }, data: { currentLatitude: null, currentLongitude: null, gpsAccuracyMeters: null, gpsUpdatedAt: null } }));
  });
});
