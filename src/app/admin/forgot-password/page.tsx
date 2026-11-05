import { AdminForgotPasswordForm } from "@/components/admin/AdminAuthForms";
import { AuthShell } from "@/components/admin/AuthShell";

export const metadata = { title: "Reset your administrator password" };

export default function AdminForgotPasswordPage() {
  return (
    <AuthShell title="Reset your password" intro="Enter your administrator email address. If it belongs to an account, we send a link that lets you choose a new password.">
      <AdminForgotPasswordForm />
    </AuthShell>
  );
}
