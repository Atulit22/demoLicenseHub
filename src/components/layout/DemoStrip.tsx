import { site } from "@/lib/site";

export function DemoStrip() {
  return (
    <div className="bg-dark text-white">
      <p className="store-container text-balance py-1.5 font-mono text-[0.6875rem] tracking-normal sm:tracking-[0.06em]">{site.demoStrip}</p>
    </div>
  );
}
