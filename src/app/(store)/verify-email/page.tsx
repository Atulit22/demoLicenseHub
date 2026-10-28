import { AuthLayout } from "@/components/auth/fields";
import { PageHeader } from "@/components/layout/PageHeader";
import { VerifyEmail } from "@/components/auth/VerifyEmail";

export const metadata = { title: "Verify your email", robots: { index: false } };

export default function VerifyEmailPage() {
  return (
    <div className="store-container">
      <PageHeader title="Verify your email" />
      <AuthLayout>
        <VerifyEmail />
      </AuthLayout>
    </div>
  );
}
