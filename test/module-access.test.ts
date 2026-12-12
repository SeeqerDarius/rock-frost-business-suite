import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireCurrentTenant = vi.fn();

class RedirectSignal extends Error {
  constructor(public url: string) {
    super(`redirect:${url}`);
  }
}

vi.mock("@/lib/tenant", () => ({ requireCurrentTenant: mockRequireCurrentTenant }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

const { requireModuleAccess, requirePlatformOperator } = await import("@/lib/auth/module-access");
const { canAccessModule, hasPermission, isPlatformOperator } = await import("@/lib/auth/permissions");

// hotel, pharmacy, and hospital are not swept here — a pre-existing gap
// (present before this list started tracking School/Hostel too), not
// something introduced by this change. Their pages are guarded the same
// way the swept modules are, just not exercised by this specific test.
const MODULE_KEYS = [
  "fleet",
  "installment",
  "crm",
  "inventory",
  "accounting",
  "hr",
  "procurement",
  "payroll",
  "analytics",
  "pos",
  "projects",
  "school",
  "hostel",
  "contracts",
] as const;

function tenant(overrides: Record<string, unknown> = {}) {
  return {
    userId: "user-1",
    organizationId: "org-1",
    organization: { id: "org-1", name: "Org", tenantCode: "org", industry: null, status: "ACTIVE" },
    role: "Member",
    roleId: "role-1",
    roleIsSystem: false,
    roleOrganizationId: "org-1",
    permissions: ["fleet.view"],
    branch: null,
    enabledModuleKeys: ["fleet"],
    accessibleModuleKeys: ["fleet"],
    memberships: [{ organizationId: "org-1", name: "Org", tenantCode: "org" }],
    ...overrides,
  };
}

function collectEntryFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectEntryFiles(absolutePath);
    return entry.name === "page.tsx" || entry.name === "actions.ts" ? [absolutePath] : [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("module-aware authorization", () => {
  it("allows an enabled module when the user has a matching permission", async () => {
    const currentTenant = tenant();
    mockRequireCurrentTenant.mockResolvedValue(currentTenant);

    await expect(requireModuleAccess("fleet")).resolves.toBe(currentTenant);
    expect(canAccessModule(currentTenant, "fleet")).toBe(true);
  });

  it("denies a disabled module even when the role retains its permission", async () => {
    const currentTenant = tenant({ enabledModuleKeys: [], accessibleModuleKeys: [] });
    mockRequireCurrentTenant.mockResolvedValue(currentTenant);

    await expect(requireModuleAccess("fleet")).rejects.toThrow("module-unavailable");
    expect(hasPermission(currentTenant, "fleet.view")).toBe(false);
  });

  it("denies an enabled module when the user has no matching permission", async () => {
    mockRequireCurrentTenant.mockResolvedValue(
      tenant({ permissions: ["org.settings.manage"], accessibleModuleKeys: [] }),
    );

    await expect(requireModuleAccess("fleet")).rejects.toThrow("module-unavailable");
  });

  it("fails closed for an unknown module key", async () => {
    mockRequireCurrentTenant.mockResolvedValue(tenant());

    await expect(requireModuleAccess("unknown" as never)).rejects.toThrow("module-unavailable");
  });

  it("maps the installment module to the hirepurchase permission prefix", async () => {
    const currentTenant = tenant({
      permissions: ["hirepurchase.customers.manage"],
      enabledModuleKeys: ["installment"],
      accessibleModuleKeys: ["installment"],
    });
    mockRequireCurrentTenant.mockResolvedValue(currentTenant);

    await expect(requireModuleAccess("installment")).resolves.toBe(currentTenant);
  });

  it("allows a narrow module permission while leaving global permissions module-neutral", () => {
    const currentTenant = tenant({ permissions: ["fleet.investor.view", "org.settings.manage"] });

    expect(canAccessModule(currentTenant, "fleet")).toBe(true);
    expect(hasPermission(currentTenant, "org.settings.manage")).toBe(true);
  });

  it("requires platform role provenance, not only the Super Admin display name", async () => {
    const spoofedTenant = tenant({ role: "Super Admin", roleIsSystem: false, roleOrganizationId: "org-1" });
    mockRequireCurrentTenant.mockResolvedValue(spoofedTenant);
    expect(isPlatformOperator(spoofedTenant)).toBe(false);
    await expect(requirePlatformOperator()).rejects.toThrow("forbidden");

    const operatorTenant = tenant({ role: "Super Admin", roleIsSystem: true, roleOrganizationId: null });
    mockRequireCurrentTenant.mockResolvedValue(operatorTenant);
    expect(isPlatformOperator(operatorTenant)).toBe(true);
    await expect(requirePlatformOperator()).resolves.toBe(operatorTenant);
  });
});

describe("module authorization source coverage", () => {
  it("guards every module page and action with its route module key", () => {
    const allEntries = MODULE_KEYS.flatMap((moduleKey) => {
      const moduleDirectory = path.join(process.cwd(), "src", "app", "app", moduleKey);
      return collectEntryFiles(moduleDirectory).map((filePath) => ({ moduleKey, filePath }));
    });
    // This Fleet route is a leaf redirect beneath the protected Fleet layout,
    // not a data page with its own module-access query.
    const fleetRouteWrappers = [
      path.join(process.cwd(), "src", "app", "app", "fleet", "trucks", "page.tsx"),
      path.join(process.cwd(), "src", "app", "app", "fleet", "vehicles", "page.tsx"),
    ];
    const guardedFiles = allEntries.filter(({ filePath }) => !fleetRouteWrappers.includes(filePath));

    // 102, up from 95: Hostel's 7 page.tsx files (overview, buildings,
    // allocations, wardens, fees, reports, settings) join the sweep now
    // that "hostel" is in MODULE_KEYS above. Before that, 95 was up from 94
    // because src/app/app/accounting/petty-cash/page.tsx is a new guarded
    // page (requireModuleAccess("accounting")) added for the petty cash
    // workflow, and 94 was up from 80 because School's 14 page.tsx files
    // were never included in this sweep (School was missing from
    // MODULE_KEYS entirely, a real coverage gap the offline expansion's
    // milestone 11 hardening pass found and fixed - the pages themselves
    // were already correctly guarded, this sweep just was not exercising
    // them).
    // 109: Accounting Tax and VAT adds one guarded reporting page.
    // 111, up from 109: POS gains two new guarded reporting pages, Sessions
    // (a history log of past/current till sessions) and Payments (a list of
    // every payment recorded across every sale) - both requireModuleAccess("pos").
    // 112, up from 111: HR gains a Departments kanban page, requireModuleAccess("hr").
    // 114, up from 112: HR gains an employee profile page and its "full chart" org
    // hierarchy page, both requireModuleAccess("hr").
    // 115, up from 114: HR gains a Directory page, requireModuleAccess("hr").
    // 116, up from 115: HR gains a Configuration page, requireModuleAccess("hr").
    // 118, up from 116: Accounting planning adds list and plan-detail pages.
    // 119, up from 118: Fleet's tenant-scoped online-payment callback.
    // 120, up from 119: the owner-scoped Fleet vehicle detail page.
    // 121, up from 120: the Fleet Mechanics roster page, requireModuleAccess("fleet").
    // 122, up from 121: the Fleet Mechanic self-service portal page, requireModuleAccess("fleet").
    // 123, up from 122: the Fleet Vehicle Expenses page, requireModuleAccess("fleet").
    // 126, up from 123: Accounting Contacts, Bills, and Credit Notes each add one guarded page, requireModuleAccess("accounting").
    // 131, up from 126: Accounting Trial Balance, General Ledger (index + per-account), AR/AP Ageing, and Cash Flow each add one guarded page, requireModuleAccess("accounting").
    // 134 adds the School student profile and Accounting financial dashboard.
    // 135 adds the permission-guarded School Staff directory and onboarding page.
    // 136, up from 135: the School exam broadsheet page, requireModuleAccess("school").
    // 138, up from 136: the School parent/student portal page and the
    // staff-facing Portal Access page, both requireModuleAccess("school").
    // 139, up from 138: the School fee receipt page requires School access.
    // 140, up from 139: the School academic-year rollover page requires School access.
    // 141, up from 140: the Accounting Exchange Rates page, requireModuleAccess("accounting").
    // 142, up from 141: the Accounting Tax and Compliance page, requireModuleAccess("accounting").
    // 143, up from 142: the Accounting Tax Reports page, requireModuleAccess("accounting").
    // 151, up from 143: Contract Management joins the sweep with 8 guarded pages (dashboard, register, new, detail, edit, templates, clauses, settings).
    // 156, up from 155: the Payroll Deductions page, requireModuleAccess("payroll").
    // 162, up from 156: School communications adds six guarded pages (Messages, a conversation, Announcements, and the portal's Messages, conversation, and Announcements), requireModuleAccess("school").
    // 164, up from 162: School chat replaces the four conversation pages (staff and portal list and detail) with six (chat list, a chat, group info, new chat, broadcast, archived), requireModuleAccess("school").
    // 170, up from 164: School Assignments & Assessments adds six guarded pages (staff list, detail, preview, submission review, and the portal list and detail), requireModuleAccess("school").
    // 172 total route pages. Fleet's Vehicles and Trucks files are wrappers
    // whose module boundary is the Fleet layout, leaving 170 leaf pages here.
    expect(allEntries.filter(({ filePath }) => filePath.endsWith("page.tsx"))).toHaveLength(172);
    expect(guardedFiles.filter(({ filePath }) => filePath.endsWith("page.tsx"))).toHaveLength(170);
    // 52, up from 51: src/app/app/accounting/petty-cash/actions.ts is a new
    // 53, up from 52: src/app/app/hostel/actions.ts (one shared file for
    // all Hostel Server Actions, same shape as School's) joins the sweep
    // now that "hostel" is in MODULE_KEYS. Before that, 52 was up from 51
    // because src/app/app/accounting/petty-cash/actions.ts is a new
    // guarded actions file for the petty cash workflow, and 51 was up from
    // 50 because School's single actions.ts was included for the same
    // reason as the page.tsx count above.
    // 58: Accounting Tax and VAT adds one separately guarded action file.
    // 59, up from 58: HR's employee-profile actions.ts (Launch Plan, mark-activity-done)
    // is a new guarded actions file, requireModuleAccess("hr").
    // 60, up from 59: HR's configuration/actions.ts (Skill Types, Skills) is a new
    // guarded actions file, requireModuleAccess("hr").
    // 61, up from 60: Accounting planning adds one separately guarded action file.
    // 62, up from 61: the Fleet Mechanics roster's actions.ts, requireModuleAccess("fleet").
    // 63, up from 62: the Fleet Mechanic self-service portal's actions.ts, requireModuleAccess("fleet").
    // 64, up from 63: the Fleet Vehicle Expenses page's actions.ts, requireModuleAccess("fleet").
    // 67, up from 64: Accounting Contacts, Bills, and Credit Notes each add one guarded actions.ts, requireModuleAccess("accounting").
    // 68, up from 67: the bank-reconciliation workspace's actions.ts, requireModuleAccess("accounting").
    // 69 adds School Staff invitation and access-management actions.
    // 70, up from 69: the School Portal Access actions.ts (guardian/student portal invites), requireModuleAccess("school").
    // 71, up from 70: the Accounting Exchange Rates actions.ts, requireModuleAccess("accounting").
    // 72, up from 71: the Accounting Tax and Compliance actions.ts, requireModuleAccess("accounting").
    // 73, up from 72: Contract Management's single actions.ts, requireModuleAccess("contracts").
    // 74, up from 73: the Payroll Deductions actions.ts, requireModuleAccess("payroll").
    // 77, up from 74: School communications adds three guarded actions files (messages, announcements, portal messages), requireModuleAccess("school").
    // 76, down from 77: one School chat actions file replaces the staff and portal conversation actions files.
    // 77, up from 76: src/app/app/school/assignments/actions.ts, requireModuleAccess("school") for staff and student actions.
    // 78: Fleet adds the Trips & Waybills actions, guarded by requireModuleAccess("fleet").
    expect(guardedFiles.filter(({ filePath }) => filePath.endsWith("actions.ts"))).toHaveLength(78);

    for (const { moduleKey, filePath } of guardedFiles) {
      const source = readFileSync(filePath, "utf8");
      expect(source, filePath).toContain(`requireModuleAccess("${moduleKey}")`);
      expect(source, filePath).not.toContain("requireCurrentTenant");
    }
  });

  it("keeps the Fleet Vehicles and Trucks route wrappers inside the module boundary", () => {
    const route = readFileSync("src/app/app/fleet/trucks/page.tsx", "utf8");
    const vehiclesRoute = readFileSync("src/app/app/fleet/vehicles/page.tsx", "utf8");
    const layout = readFileSync("src/app/app/fleet/layout.tsx", "utf8");
    expect(route).toContain('redirect("/app/fleet/vehicles?category=TRUCK")');
    expect(vehiclesRoute).toContain('from "./fleet-vehicles-page"');
    expect(layout).toContain('canAccessModule(tenant, "fleet")');
  });

  it("guards every module dashboard widget and every platform page at the leaf boundary", () => {
    const widgetKeys = MODULE_KEYS.filter((moduleKey) => moduleKey !== "analytics");
    for (const moduleKey of widgetKeys) {
      const widgetPath = path.join(process.cwd(), "src", "modules", moduleKey, "dashboard-widget.tsx");
      const source = readFileSync(widgetPath, "utf8");
      expect(source, widgetPath).toContain(`requireModuleAccess("${moduleKey}")`);
    }

    for (const pageName of ["dashboard", "organizations", "modules", "activity", "subscriptions", "billing", "trials"]) {
      const pagePath = path.join(process.cwd(), "src", "app", "app", "platform", pageName, "page.tsx");
      expect(readFileSync(pagePath, "utf8"), pagePath).toContain("requirePlatformOperator()");
    }
  });
});
