import { PageHeader } from "@/components/layout/PageHeader";
import { catalogueSource, site } from "@/lib/site";

export const metadata = { title: "Demonstration notice" };

const catalogueData =
  catalogueSource === "client"
    ? "The catalogue is based on information provided by the client. It is shown for demonstration and evaluation and does not replace the client's own records."
    : "The catalogue currently contains placeholder data. It will be replaced with the client's catalogue information; until then none of the names, descriptions or prices should be read as client data.";

const POINTS = [
  { id: "environment", title: "Demonstration environment", text: "This is a demonstration environment, not a live commercial service." },
  { id: "catalogue-data", title: "Catalogue data", text: catalogueData },
  { id: "evaluation", title: "Purpose of the information", text: "Displayed information is for demonstration and evaluation purposes only." },
  { id: "prices", title: "Prices and availability", text: "Prices are labelled “Demo price · excl. VAT” and availability “Demo availability”. They may not represent live commercial values." },
  { id: "checkout", title: "Demo basket and checkout", text: "The basket and checkout are demonstrations. There is no account or payment, nothing is charged and no real order can be placed." },
  { id: "keys", title: "Licence keys", text: "No licences are sold or delivered in this demo." },
  { id: "company", title: "Production information", text: "Company, legal, VAT and payment information is not configured and will be added for production." },
] as const;

export default function DemoNoticePage() {
  return (
    <div className="store-container max-w-3xl pb-16">
      <PageHeader title="Demonstration notice">{site.demoNotice}</PageHeader>
      <dl className="divide-y divide-line">
        {POINTS.map((p) => (
          <div key={p.id} id={p.id} className="scroll-mt-6 py-4 lg:scroll-mt-24 sm:grid sm:grid-cols-[14rem_1fr] sm:gap-6">
            <dt className="font-medium">{p.title}</dt>
            <dd className="mt-1 text-fg-muted sm:mt-0">{p.text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
