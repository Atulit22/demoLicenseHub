import { AuthLayout } from "@/components/auth/fields";
import { PageHeader } from "@/components/layout/PageHeader";
import { ResetPasswordForm } from "@/components/auth/ResetPasswordForm";

export const metadata = { title: "Choose a new password", robots: { index: false } };

export default function ResetPasswordPage() {
  return (
    <div className="store-container">
      <PageHeader title="Choose a new password">Changing your password signs you out on every device.</PageHeader>
      <AuthLayout>
        <ResetPasswordForm />
      </AuthLayout>
    </div>
  );
}
