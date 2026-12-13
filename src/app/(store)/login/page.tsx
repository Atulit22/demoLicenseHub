import { Suspense } from "react";
import { AuthLayout } from "@/components/auth/fields";
import { LoginForm } from "@/components/auth/LoginForm";
import { PageHeader } from "@/components/layout/PageHeader";

export const metadata = { title: "Sign in", robots: { index: false, follow: false } };

export default function LoginPage() {
  return (
    <div className="store-container">
      <PageHeader title="Sign in">Use your Tresbizz account to manage your details and saved addresses.</PageHeader>
      <AuthLayout aside={<p>Signing in does not open online ordering. You can keep browsing, saving and comparing products whether or not you have an account.</p>}>
        <Suspense fallback={null}>
          <LoginForm />
        </Suspense>
      </AuthLayout>
    </div>
  );
}
