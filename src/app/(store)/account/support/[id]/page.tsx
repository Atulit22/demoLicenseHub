import { TicketThread } from "@/components/support/SupportViews";

export const metadata = { title: "Support request" };

export default async function SupportTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TicketThread id={id} />;
}
