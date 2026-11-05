import { AdminAcceptInviteForm } from "@/components/admin/AdminAuthForms";
import { AuthShell } from "@/components/admin/AuthShell";

export const metadata = { title: "Accept your administrator invitation" };

export default function AdminAcceptInvitePage() {
  return (
    <AuthShell title="Accept your invitation" intro="You have been invited to administer LicenseHub. Choose a password to create your account. The role you receive was set by the person who invited you.">
      <AdminAcceptInviteForm />
    </AuthShell>
  );
}
