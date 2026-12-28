import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Tone = "neutral" | "green" | "red" | "amber" | "blue";

const tones: Record<Tone, string> = {
  neutral: "bg-[#e9eeeb] text-muted",
  green: "bg-jade-soft text-jade-deep",
  red: "bg-vermilion-soft text-vermilion",
  amber: "bg-amber-soft text-amber",
  blue: "bg-blue-soft text-[#2f6680]"
};

export function Badge({
  tone = "neutral",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold leading-tight",
        tones[tone],
        className
      )}
      {...props}
    />
  );
}
