/**
 * Join class names, letting later Tailwind classes win over earlier ones that
 * set the same property.
 *
 * shadcn's own components import this straight from the `cn` package (its
 * replacement for clsx + tailwind-merge). Components from other registries —
 * React Bits among them — still look for it here, at `@/lib/utils`, so this
 * file hands on the same function rather than keeping a second implementation.
 */
export { cn } from "cn";
