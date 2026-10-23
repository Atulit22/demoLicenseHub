import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentProps } from "react";
import { cx } from "@/lib/cx";

type Variant = "primary" | "outline" | "light";
type Size = "md" | "lg";

const base =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-store-sm font-medium transition-[background-color,color,border-color,transform] duration-150 active:translate-y-px disabled:cursor-not-allowed";
const variants: Record<Variant, string> = {
  primary: "bg-primary text-on-primary hover:bg-primary-hover disabled:bg-surface-muted disabled:text-fg-subtle disabled:hover:bg-surface-muted",
  light: "bg-white text-[#0e1a38] hover:bg-white/90",
  outline: "border border-line-strong bg-surface text-fg hover:bg-surface-muted disabled:text-fg-subtle disabled:hover:bg-surface",
};
const sizes: Record<Size, string> = { md: "h-10 px-4 text-sm", lg: "h-11 px-5 text-sm" };

export function buttonClass(variant: Variant = "primary", size: Size = "md", extra?: string) {
  return cx(base, variants[variant], sizes[size], extra);
}

export function Button({
  variant,
  size,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button className={buttonClass(variant, size, className)} {...props} />;
}

export function ButtonLink({
  variant,
  size,
  className,
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...props} />;
}
