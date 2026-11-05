import { AdminResetPasswordForm } from "@/components/admin/AdminAuthForms";
import { AuthShell } from "@/components/admin/AuthShell";

export const metadata = { title: "Choose a new administrator password" };

export default function AdminResetPasswordPage() {
  return (
    <AuthShell title="Choose a new password" intro="Changing your password signs you out on every device. Two-step verification, if you use it, stays on.">
      <AdminResetPasswordForm />
    </AuthShell>
  );
}
