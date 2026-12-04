import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireCurrentTenant = vi.fn();
const mockIsPlatformOperator = vi.fn();
const mockVerifyCurrentPassword = vi.fn();
const mockLogAuditEvent = vi.fn();

const tx = {
  organization: {
    findUnique: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
    create: vi.fn(),
  },
  user: { upsert: vi.fn(), update: vi.fn() },
  organizationMember: { create: vi.fn(), findFirst: vi.fn() },
};

const mockDb = {
  user: { findUnique: vi.fn() },
  organization: { findUnique: vi.fn(), findFirst: vi.fn() },
  organizationMember: { findFirst: vi.fn() },
  role: { findFirst: vi.fn() },
  $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
};

class RedirectSignal extends Error {
  constructor(public url: string) {
    super(`redirect:${url}`);
  }
}

vi.mock("@/lib/db", () => ({ db: mockDb }));
vi.mock("@/lib/tenant", () => ({ requireCurrentTenant: mockRequireCurrentTenant }));
vi.mock("@/lib/auth/permissions", () => ({ isPlatformOperator: mockIsPlatformOperator }));
vi.mock("@/lib/auth/verify-password", () => ({ verifyCurrentPassword: mockVerifyCurrentPassword }));
vi.mock("@/lib/audit", () => ({ logAuditEvent: mockLogAuditEvent }));
vi.mock("@/lib/auth/invitations", () => ({
  createInvitation: vi.fn(),
  correctPendingInvitationEmail: vi.fn(),
  markInvitationDeliveryFailed: vi.fn(),
  resendInvitation: vi.fn(),
  InvitationError: class InvitationError extends Error {},
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/app-url", () => ({ buildAppUrl: vi.fn() }));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

const {
  createOrganization,
  permanentlyDeleteOrganization,
  scheduleOrganizationDeletion,
  updateOrganizationOwnerPhone,
  updateOrganizationStatus,
} = await import("@/app/app/platform/organizations/actions");

const tenant = {
  userId: "user-platform",
  organizationId: "platform-org",
};

function data(fields: Record<string, string>) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  return formData;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCurrentTenant.mockResolvedValue(tenant);
  mockIsPlatformOperator.mockReturnValue(true);
  mockVerifyCurrentPassword.mockResolvedValue(true);
  mockDb.user.findUnique.mockResolvedValue(null);
  mockDb.organizationMember.findFirst.mockResolvedValue(null);
  mockDb.organization.findUnique.mockResolvedValue({
    id: "target-org",
    name: "Target",
    tenantCode: "target-org",
    status: "ACTIVE",
    deletionScheduledFor: null,
  });
  tx.organization.findUnique.mockResolvedValue({
    id: "target-org",
    status: "ACTIVE",
    deletionScheduledFor: null,
  });
  tx.organization.update.mockResolvedValue({ id: "target-org" });
  tx.organization.deleteMany.mockResolvedValue({ count: 1 });
  tx.organizationMember.findFirst.mockResolvedValue(null);
  tx.user.update.mockResolvedValue({ id: "owner-user" });
});

describe("platform organization lifecycle", () => {
  it("rejects using the platform owner's identity as a tenant owner", async () => {
    mockDb.user.findUnique.mockResolvedValue({ id: "user-platform" });
    mockDb.organization.findUnique.mockResolvedValue(null);
    mockDb.organizationMember.findFirst.mockResolvedValue({ id: "platform-membership" });

    await expect(
      createOrganization(data({
        name: "Tenant One",
        ownerEmail: "owner@example.com",
        industry: "",
        billingEmail: "",
        email: "",
        phone: "",
        website: "",
        country: "",
        region: "",
        city: "",
        address: "",
        currency: "GHS",
        timezone: "Africa/Accra",
        defaultLanguage: "en",
      })),
    ).rejects.toThrow("platform-owner");

    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it("rejects organization status changes from a non-platform user", async () => {
    mockIsPlatformOperator.mockReturnValue(false);
    await expect(
      updateOrganizationStatus(data({ organizationId: "target-org", status: "SUSPENDED" })),
    ).rejects.toThrow("/app/dashboard");
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it("protects an organization containing an active system Super Admin", async () => {
    mockDb.organizationMember.findFirst.mockResolvedValue({ id: "platform-membership" });
    await expect(
      updateOrganizationStatus(data({ organizationId: "target-org", status: "SUSPENDED" })),
    ).rejects.toThrow("platform-anchor");
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it("requires the current password before scheduling deletion", async () => {
    mockVerifyCurrentPassword.mockResolvedValue(false);
    await expect(
      scheduleOrganizationDeletion(data({
        organizationId: "target-org",
        confirmTenantCode: "target-org",
        confirmPassword: "wrong",
      })),
    ).rejects.toThrow("wrong-password");
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it("schedules deletion instead of immediately deleting tenant data", async () => {
    await expect(
      scheduleOrganizationDeletion(data({
        organizationId: "target-org",
        confirmTenantCode: "target-org",
        confirmPassword: "correct",
      })),
    ).rejects.toThrow("deletion=scheduled");

    expect(tx.organization.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "CANCELLED",
        deletionPreviousStatus: "ACTIVE",
        deletionScheduledFor: expect.any(Date),
      }),
    }));
    expect(tx.organization.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses permanent deletion before the recovery deadline", async () => {
    mockDb.organization.findUnique.mockResolvedValue({
      id: "target-org",
      name: "Target",
      tenantCode: "target-org",
      status: "CANCELLED",
      deletionScheduledFor: new Date(Date.now() + 60_000),
    });
    await expect(
      permanentlyDeleteOrganization(data({
        organizationId: "target-org",
        confirmTenantCode: "target-org",
        confirmPassword: "correct",
      })),
    ).rejects.toThrow("not-ready");
    expect(tx.organization.deleteMany).not.toHaveBeenCalled();
  });

  it("preserves a platform-level audit record when permanent deletion becomes eligible", async () => {
    mockDb.organization.findUnique.mockResolvedValue({
      id: "target-org",
      name: "Target",
      tenantCode: "target-org",
      status: "CANCELLED",
      deletionScheduledFor: new Date(Date.now() - 60_000),
    });
    await expect(
      permanentlyDeleteOrganization(data({
        organizationId: "target-org",
        confirmTenantCode: "target-org",
        confirmPassword: "correct",
      })),
    ).rejects.toThrow("deleted=1");
    expect(tx.organization.deleteMany).toHaveBeenCalled();
    expect(mockLogAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: null, action: "organization.permanently_deleted" }),
      tx,
    );
  });

  it("updates the contact phone for a pending Organization Owner without changing security settings", async () => {
    tx.organizationMember.findFirst.mockResolvedValue({ id: "c123456789012345678901234", userId: "owner-user" });

    await expect(updateOrganizationOwnerPhone(data({
      organizationId: "c123456789012345678901234",
      membershipId: "c123456789012345678901235",
      phone: "+233 24 123 4567",
    }))).rejects.toThrow("section=owner&ownerPhone=updated");

    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: "owner-user" },
      data: { phone: "+233 24 123 4567" },
    });
    expect(mockLogAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: "organization.owner_phone_updated",
      metadata: { accountContactPhoneUpdated: true },
    }), tx);
  });
});
