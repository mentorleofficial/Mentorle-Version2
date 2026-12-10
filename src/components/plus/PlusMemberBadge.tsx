import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

interface PlusMemberBadgeProps {
  className?: string;
  label?: string;
}

const Chip = ({ className, label = "Plus" }: { className?: string; label?: string }) => (
  <span
    className={cn(
      "inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary",
      className,
    )}
  >
    <Sparkles className="h-3 w-3" />
    {label}
  </span>
);

const PlusMemberBadge = ({ className, label = "Plus" }: PlusMemberBadgeProps) => <Chip className={className} label={label} />;

export default PlusMemberBadge;
