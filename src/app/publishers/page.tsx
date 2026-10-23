import { DirectoryList } from "@/components/catalogue/DirectoryList";
import { PublisherItem } from "@/components/catalogue/PublisherItem";
import { PageHeader } from "@/components/layout/PageHeader";
import { getPublisherEntries } from "@/lib/catalogue";
import { site } from "@/lib/site";

export const metadata = { title: "Publishers" };

export default function PublishersPage() {
  return (
    <div className="store-container pb-16">
      <PageHeader title="Publishers">
        {site.publishersNote}
      </PageHeader>
      <div className="pt-6">
        <DirectoryList>
          {getPublisherEntries().map((p) => (
            <PublisherItem key={p.slug} entry={p} />
          ))}
        </DirectoryList>
      </div>
    </div>
  );
}
