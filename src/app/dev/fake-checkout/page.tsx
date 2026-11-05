import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { FakeCheckout } from "@/components/dev/FakeCheckout";
import { loadConfig } from "@/server/commerce/config";

export const metadata = { title: "Fake payment (development)", robots: { index: false } };

// DEVELOPMENT ONLY. The fake payment provider's "hosted payment page": lets a developer pay, decline or abandon an order without any real
// provider. Answers 404 in production and whenever the configured payment provider is not "fake".
export default function FakeCheckoutPage() {
  return (
    <Suspense fallback={null}>
      <Gate />
    </Suspense>
  );
}

async function Gate() {
  await connection(); // read the environment per request, never at build time
  const config = loadConfig(process.env);
  if (process.env.NODE_ENV === "production" || config.paymentProvider !== "fake") notFound();
  return <FakeCheckout />;
}
