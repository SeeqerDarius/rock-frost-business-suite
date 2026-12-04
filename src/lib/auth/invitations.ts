import "server-only";

import { randomBytes, createHash } from "node:crypto";
import { db } from "@/lib/db";
import { logAuditEvent } from "@/lib/audit";
import { isPlatformUser } from "@/lib/auth/platform-identity";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { ensureFleetDriverForUser, ensureFleetOwnerForUser } from "@/modules/fleet/service";
import { ensureHrEmployeeForUser } from "@/modules/hr/service";

const INVITE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RESEND_COOLDOWN_MS = 60 * 1000; // 1 resend per minute per invitation

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class InvitationError extends Error {}
export class InvitationAcceptError extends Error {
  constructor(public reason: "invalid" | "already-accepted" | "revoked" | "expired" | "existing-account" | "not-active" | "wrong-account" | "platform-owner") {
    super(reason);
  }
}

/**
 * Issues a fresh invitation token bound to one specific membership (not an
 * email). Upserts on `membershipId` so re-inviting the same membership (e.g.
 * an admin retries right after the first attempt) replaces the token rather
 * than creating a duplicate row — the raw token is returned only to build
 * the email link and is never stored; the database only ever holds its
 * SHA-256 hash.
 */
export async function createInvitation(input: {
  organizationId: string;
  membershipId: string;
  email: string;
  createdById?: string | null;
}): Promise<string> {
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + INVITE_TOKEN_TTL_MS);

  await db.invitation.upsert({
    where: { membershipId: input.membershipId },
    update: {
      tokenHash,
      status: "PENDING",
      expiresAt,
      createdById: input.createdById,
      resentCount: 0,
      lastSentAt: new Date(),
      lastDeliveryFailed: false,
      acceptedAt: null,
    },
    create: {
      organizationId: input.organizationId,
      membershipId: input.membershipId,
      email: input.email,
      tokenHash,
      expiresAt,
      createdById: input.createdById,
      lastSentAt: new Date(),
    },
  });

  return token;
}

/** Records that the invite email failed to send, without invalidating the token — an admin can still resend or share the link manually. */
export async function markInvitationDeliveryFailed(membershipId: string): Promise<void> {
  await db.invitation.updateMany({ where: { membershipId }, data: { lastDeliveryFailed: true } });
}

/**
 * Issues a new token for an existing PENDING invitation (simple rate limit:
 * at most one resend per minute, so a slow admin double-click doesn't burn
 * through the 7-day window pointlessly). Returns the fresh raw token.
 */
export async function resendInvitation(organizationId: string, membershipId: string): Promise<string> {
  const invitation = await db.invitation.findFirst({ where: { membershipId, organizationId } });
  if (!invitation) throw new InvitationError("Invitation not found.");
  if (invitation.status !== "PENDING") throw new InvitationError("This invitation is no longer pending.");
  if (invitation.lastSentAt && Date.now() - invitation.lastSentAt.getTime() < RESEND_COOLDOWN_MS) {
    throw new InvitationError("Please wait a moment before resending this invitation.");
  }

  const token = randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + INVITE_TOKEN_TTL_MS);

  await db.invitation.update({
    where: { id: invitation.id },
    data: { tokenHash, expiresAt, resentCount: { increment: 1 }, lastSentAt: new Date(), lastDeliveryFailed: false },
  });

  return token;
}

/**
 * Corrects the email on an unaccepted invitation and rotates its token so
 * the old destination cannot use an outstanding link. If the new address
 * already belongs to another account, the membership is moved to that
 * account instead of changing a shared identity's email.
 */
export async function correctPendingInvitationEmail(input: {
  organizationId: string;
  membershipId: string;
  email: string;
}): Promise<string> {
  const email = input.email.trim().toLowerCase();
  const token = randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TOKEN_TTL_MS);

  try {
    await db.$transaction(async (tx) => {
      const invitation = await tx.invitation.findFirst({
        where: { organizationId: input.organizationId, membershipId: input.membershipId },
        include: { membership: { include: { user: true } } },
      });
      if (
        !invitation ||
        invitation.status !== "PENDING" ||
        invitation.membership.status !== "INVITED"
      ) {
        throw new InvitationError("not-editable");
      }

      const existingUser = await tx.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
      });
      const oldUser = invitation.membership.user;
      let destinationUserId = oldUser.id;

      if (existingUser && existingUser.id !== oldUser.id) {
        if (await isPlatformUser(existingUser.id, tx)) throw new InvitationError("platform-owner");
        const existingMembership = await tx.organizationMember.findUnique({
          where: { organizationId_userId: { organizationId: input.organizationId, userId: existingUser.id } },
          select: { id: true },
        });
        if (existingMembership) throw new InvitationError("already-member");
        destinationUserId = existingUser.id;
      } else if (oldUser.email.toLowerCase() !== email) {
        const otherMemberships = await tx.organizationMember.count({
          where: { userId: oldUser.id, id: { not: input.membershipId } },
        });
        if (oldUser.status === "INVITED" && otherMemberships === 0) {
          await tx.user.update({ where: { id: oldUser.id }, data: { email } });
        } else {
          // Do not change a shared account's global email for one tenant's
          // correction. Give this pending membership its own invited identity.
          const replacementUser = await tx.user.create({
            data: { email, name: oldUser.name, status: "INVITED" },
            select: { id: true },
          });
          destinationUserId = replacementUser.id;
        }
      }

      // Compare-and-set the pending row first. If acceptance or revocation
      // wins concurrently, the transaction aborts without changing the user.
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, organizationId: input.organizationId, status: "PENDING" },
        data: {
          email,
          tokenHash: hashToken(token),
          expiresAt,
          resentCount: { increment: 1 },
          lastSentAt: now,
          lastDeliveryFailed: false,
        },
      });
      if (claimed.count !== 1) throw new InvitationError("not-editable");

      if (destinationUserId !== oldUser.id) {
        const moved = await tx.organizationMember.updateMany({
          where: {
            id: input.membershipId,
            organizationId: input.organizationId,
            userId: oldUser.id,
            status: "INVITED",
          },
          data: { userId: destinationUserId },
        });
        if (moved.count !== 1) throw new InvitationError("not-editable");
      }
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof InvitationError) throw error;
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      throw new InvitationError("email-in-use");
    }
    throw error;
  }

  return token;
}

/** Atomically claims PENDING -> REVOKED; a concurrent accept or a second revoke click resolves to a no-op count of zero. */
export async function revokeInvitation(organizationId: string, membershipId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const invitation = await tx.invitation.findFirst({ where: { membershipId, organizationId } });
    if (!invitation) throw new InvitationError("Invitation not found.");
    const claimed = await tx.invitation.updateMany({ where: { id: invitation.id, status: "PENDING" }, data: { status: "REVOKED" } });
    if (claimed.count === 0) throw new InvitationError("This invitation can no longer be revoked.");
    await tx.organizationMember.updateMany({ where: { id: membershipId, organizationId, status: "INVITED" }, data: { status: "REMOVED" } });
  });
}

async function resolveInvitationForAccept(token: string) {
  const tokenHash = hashToken(token);
  const invitation = await db.invitation.findUnique({
    where: { tokenHash },
    include: {
      membership: {
        include: {
          user: true,
          organization: true,
          role: { include: { rolePermissions: { include: { permission: true } } } },
        },
      },
    },
  });

  if (!invitation) throw new InvitationAcceptError("invalid");
  if (invitation.status === "ACCEPTED") throw new InvitationAcceptError("already-accepted");
  if (invitation.status === "REVOKED") throw new InvitationAcceptError("revoked");
  if (invitation.expiresAt < new Date()) throw new InvitationAcceptError("expired");

  return invitation;
}

/** Read-only lookup for the /invite page to decide which UI to render (password-setup vs. "log in to accept"). Throws the same typed errors as the accept functions for a consistent error-message mapping. */
export async function previewInvitation(token: string) {
  const invitation = await resolveInvitationForAccept(token);
  return {
    email: invitation.email,
    organizationName: invitation.membership.organization.name,
    isNewUser: invitation.membership.user.status === "INVITED",
  };
}

/**
 * Accepts an invitation for a brand-new user: sets their password and
 * activates only this invitation's membership — never every INVITED
 * membership the user might have across other organizations, which was the
 * confirmed cross-tenant bug in the previous email-keyed token design.
 */
export async function acceptInvitationNewUser(token: string, passwordHash: string): Promise<{ organizationName: string; email: string }> {
  const invitation = await resolveInvitationForAccept(token);
  if (invitation.membership.user.status !== "INVITED") {
    throw new InvitationAcceptError("existing-account");
  }

  await db.$transaction(async (tx) => {
    const claimed = await tx.invitation.updateMany({
      where: {
        id: invitation.id,
        tokenHash: hashToken(token),
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw new InvitationAcceptError("invalid");
    await tx.user.update({
      where: { id: invitation.membership.userId },
      data: { passwordHash, status: "ACTIVE", sessionVersion: { increment: 1 } },
    });
    await tx.organizationMember.update({
      where: { id: invitation.membershipId },
      data: { status: "ACTIVE", joinedAt: new Date() },
    });
    // See ensureFleetDriverForUser's comment: a role granting the driver
    // self-service permission should put the person on the Fleet roster
    // the moment they're actually active, not leave that to a manager
    // remembering a second manual step.
    if (invitation.membership.role?.rolePermissions.some((rp) => rp.permission.key === PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
      await ensureFleetDriverForUser(tx, invitation.organizationId, invitation.membership.userId);
    }
    if (invitation.membership.role?.name === "Vehicle Owner") {
      await ensureFleetOwnerForUser(tx, invitation.organizationId, invitation.membership.userId);
    }
    await ensureHrEmployeeForUser(tx, invitation.organizationId, invitation.membership.userId, invitation.membership.role?.name, {
      branchId: invitation.membership.branchId,
      joinedAt: new Date(),
      actorId: invitation.membership.userId,
      membershipId: invitation.membershipId,
    });
    await logAuditEvent(
      {
        organizationId: invitation.organizationId,
        userId: invitation.membership.userId,
        membershipId: invitation.membershipId,
        module: "administration",
        action: "invitation.accepted",
        entityName: "OrganizationMember",
        entityId: invitation.membershipId,
        metadata: { path: "new-user" },
      },
      tx,
    );
  });

  return { organizationName: invitation.membership.organization.name, email: invitation.membership.user.email };
}

/**
 * Accepts an invitation for an already-existing, already-active user — the
 * password is never touched. Requires the currently authenticated session to
 * belong to the exact user the invitation targets; the caller (the "confirm
 * invitation" action) is responsible for redirecting to /login first if
 * there's no session yet.
 */
export async function acceptInvitationExistingUser(token: string, sessionUserId: string): Promise<{ organizationName: string }> {
  const invitation = await resolveInvitationForAccept(token);
  if (invitation.membership.user.status !== "ACTIVE") {
    throw new InvitationAcceptError("not-active");
  }
  if (invitation.membership.userId !== sessionUserId) {
    throw new InvitationAcceptError("wrong-account");
  }
  if (await isPlatformUser(sessionUserId)) {
    throw new InvitationAcceptError("platform-owner");
  }

  await db.$transaction(async (tx) => {
    const claimed = await tx.invitation.updateMany({
      where: {
        id: invitation.id,
        tokenHash: hashToken(token),
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      data: { status: "ACCEPTED", acceptedAt: new Date() },
    });
    if (claimed.count !== 1) throw new InvitationAcceptError("invalid");
    await tx.organizationMember.update({
      where: { id: invitation.membershipId },
      data: { status: "ACTIVE", joinedAt: new Date() },
    });
    if (invitation.membership.role?.rolePermissions.some((rp) => rp.permission.key === PERMISSIONS.FLEET_DRIVER_SELF_SERVICE)) {
      await ensureFleetDriverForUser(tx, invitation.organizationId, sessionUserId);
    }
    if (invitation.membership.role?.name === "Vehicle Owner") {
      await ensureFleetOwnerForUser(tx, invitation.organizationId, sessionUserId);
    }
    await ensureHrEmployeeForUser(tx, invitation.organizationId, sessionUserId, invitation.membership.role?.name, {
      branchId: invitation.membership.branchId,
      joinedAt: new Date(),
      actorId: sessionUserId,
      membershipId: invitation.membershipId,
    });
    await logAuditEvent(
      {
        organizationId: invitation.organizationId,
        userId: sessionUserId,
        membershipId: invitation.membershipId,
        module: "administration",
        action: "invitation.accepted",
        entityName: "OrganizationMember",
        entityId: invitation.membershipId,
        metadata: { path: "existing-user" },
      },
      tx,
    );
  });

  return { organizationName: invitation.membership.organization.name };
}
