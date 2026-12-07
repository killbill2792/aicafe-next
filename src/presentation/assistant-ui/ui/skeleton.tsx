// Assistant UI registry: d640d5107d1e12d90047768d2bc6ff6ffbfd0e4b/packages/ui/src/components/react/ui/base/skeleton.tsx
import { cn } from "../lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("bg-muted animate-pulse rounded-md", className)}
      {...props}
    />
  );
}

export { Skeleton };
