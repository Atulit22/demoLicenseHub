import { AuthLayout } from "@/components/auth/fields";
import { ForgotPasswordForm } from "@/components/auth/ForgotPasswordForm";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Forgot your password?", robots: { index: false, follow: false } };

export default function ForgotPasswordPage() {
  return (
    <div className="store-container">
      <PageHeader title="Forgot your password?">Enter your email address and we will send a link to choose a new one.</PageHeader>
      <AuthLayout>
        <ForgotPasswordForm />
      </AuthLayout>
    </div>
  );
}
