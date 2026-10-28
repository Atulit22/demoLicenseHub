import { Boxes, Briefcase, MonitorCog, Cloud, Code, FileText, GraduationCap, Package, Palette, ShieldCheck, Wrench, type LucideIcon } from "lucide-react";

// One icon family (Lucide, ISC) for the whole app. Swap this map to change category icons.
const ICONS: Record<string, LucideIcon> = {
  productivity: FileText,
  security: ShieldCheck,
  "developer-tools": Code,
  "backup-storage": Cloud,
  "design-creative": Palette,
  "operating-systems": MonitorCog,
  windows: MonitorCog,
  "design-engineering": Boxes,
  utilities: Wrench,
  business: Briefcase,
  education: GraduationCap,
};

export function CategoryIcon({ slug, className }: { slug: string; className?: string }) {
  const Icon = ICONS[slug] ?? Package;
  return <Icon className={className} aria-hidden />;
}
