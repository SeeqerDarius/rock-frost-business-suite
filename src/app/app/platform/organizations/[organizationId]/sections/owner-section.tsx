import { UsersRound } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/feedback/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/school/section-card";
import { correctOrganizationInvitationEmail, updateOrganizationOwnerPhone } from "../../actions";
import type { OrganizationDetail } from "./data";

export function OwnerSection({ organization }: { organization: OrganizationDetail }) {
  const owners = organization.members.filter(
    (member) => member.role?.name === "Organization Owner" && member.status !== "REMOVED",
  );

  return (
    <SectionCard
      title="Organization owner"
      description="Manage the owner’s contact details and pending account invitation for this organization."
    >
      {owners.length === 0 ? (
        <EmptyState
          icon={UsersRound}
          title="No organization owner is assigned"
          description="Assign an Organization Owner role from the Members and access section."
        />
      ) : (
        <div className="space-y-4">
          {owners.map((owner) => (
            <div key={owner.id} className="rounded-lg border p-4">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold">{owner.user.name || owner.user.email}</h2>
                  <p className="text-sm text-muted-foreground">{owner.user.email}</p>
                </div>
                <Badge variant={owner.status === "ACTIVE" ? "default" : "outline"}>{owner.status}</Badge>
              </div>

              {owner.status === "INVITED" ? (
                <form action={correctOrganizationInvitationEmail} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <input type="hidden" name="organizationId" value={organization.id} />
                  <input type="hidden" name="membershipId" value={owner.id} />
                  <div className="space-y-2">
                    <Label htmlFor={`owner-email-${owner.id}`}>Owner invitation email</Label>
                    <Input
                      id={`owner-email-${owner.id}`}
                      name="email"
                      type="email"
                      defaultValue={owner.user.email}
                      required
                      maxLength={320}
                      autoComplete="email"
                    />
                  </div>
                  <Button type="submit">Save email and send invite</Button>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    Saving replaces the pending address, invalidates its old link, and sends a fresh seven-day invitation.
                  </p>
                </form>
              ) : (
                <div className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                  This owner has an active account. Their sign-in email can be changed from their own profile with their current password.
                </div>
              )}

              <form action={updateOrganizationOwnerPhone} className="mt-5 grid gap-3 border-t pt-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <input type="hidden" name="organizationId" value={organization.id} />
                <input type="hidden" name="membershipId" value={owner.id} />
                <div className="space-y-2">
                  <Label htmlFor={`owner-phone-${owner.id}`}>Owner contact phone</Label>
                  <Input
                    id={`owner-phone-${owner.id}`}
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    maxLength={40}
                    defaultValue={owner.user.phone ?? ""}
                    placeholder="Include country code where possible"
                  />
                </div>
                <Button type="submit" variant="outline">Save phone</Button>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  This updates the owner’s account contact phone across organizations. It does not change their separately verified two-factor phone.
                </p>
              </form>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
