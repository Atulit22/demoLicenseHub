import { AuthLayout } from "@/components/auth/fields";
import { RegisterForm } from "@/components/auth/RegisterForm";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Create an account", robots: { index: false, follow: false } };

export default function RegisterPage() {
  return (
    <div className="store-container">
      <PageHeader title="Create an account">An account keeps your details and addresses together.</PageHeader>
      <AuthLayout
        aside={
          <ul className="list-disc space-y-2 pl-5">
            <li>You will be signed in as soon as the account is created.</li>
            <li>We send a link to confirm your email address.</li>
            <li>Online ordering is not open yet; an account does not change that.</li>
          </ul>
        }
      >
        <RegisterForm />
      </AuthLayout>
    </div>
  );
}
