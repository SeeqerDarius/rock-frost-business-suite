import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDb = {
  fleetTrip: { findMany: vi.fn(), create: vi.fn() },
  fleetVehicle: { findFirst: vi.fn(), update: vi.fn() },
  fleetDriver: { findFirst: vi.fn() },
  fleetVehicleExpense: { create: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("@/lib/db", () => ({ db: mockDb }));
const trips = await import("@/modules/fleet/trips");

const input = {
  vehicleId: "vehicle-1",
  driverId: "driver-1",
  waybillNumber: "WB-001",
  origin: "Depot",
  destination: "Warehouse",
  departedAt: new Date("2025-12-04T08:00:00Z"),
  odometerStartKm: 1200,
  fuelType: "DIESEL" as const,
  fuelOpeningLiters: "30",
  fuelPurchasedLiters: "0",
  cargoItems: [{ goodsName: "Fertilizer", quantity: "4", quantityUnit: "bags" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.$transaction.mockImplementation((callback: (tx: typeof mockDb) => unknown) => callback(mockDb));
});

describe("truck-only mapped trip records", () => {
  it("rejects cars before recording a waybill", async () => {
    mockDb.fleetVehicle.findFirst.mockResolvedValue({ id: "vehicle-1", branchId: null, mileage: 1000, category: "CAR" });
    await expect(trips.createFleetTrip("org-1", input, "actor-1")).rejects.toThrow("Trips and waybills are available for trucks only.");
    expect(mockDb.fleetTrip.create).not.toHaveBeenCalled();
  });

  it("records truck waybills without retaining Google Maps route results", async () => {
    mockDb.fleetVehicle.findFirst.mockResolvedValue({ id: "vehicle-1", branchId: null, mileage: 1000, category: "TRUCK" });
    mockDb.fleetDriver.findFirst.mockResolvedValue({ id: "driver-1" });
    mockDb.fleetTrip.create.mockResolvedValue({ id: "trip-1" });
    await trips.createFleetTrip("org-1", input, "actor-1");
    const createCall = mockDb.fleetTrip.create.mock.calls[0]?.[0];
    expect(createCall.data).toMatchObject({ origin: "Depot", destination: "Warehouse", departedAt: input.departedAt, odometerStartKm: 1200 });
    expect(createCall.data).not.toHaveProperty("estimatedDistanceKm");
    expect(createCall.data).not.toHaveProperty("estimatedDurationMin");
  });
});
