import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      "min-h-9 w-full rounded-[5px] border border-[var(--line-strong)] bg-white px-3 py-1.5 text-[13px] text-ink outline-none placeholder:text-[#87958f] hover:border-[#91a79c] focus:border-jade focus:ring-2 focus:ring-jade/15 disabled:cursor-not-allowed disabled:bg-[#edf1ee]",
      className
    )}
    {...props}
  />
));
Input.displayName = "Input";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      "w-full resize-y rounded-[5px] border border-[var(--line-strong)] bg-white px-3 py-2 text-[13px] text-ink outline-none placeholder:text-[#87958f] hover:border-[#91a79c] focus:border-jade focus:ring-2 focus:ring-jade/15",
      className
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";

export const selectClassName =
  "min-h-9 w-full rounded-[5px] border border-[var(--line-strong)] bg-white px-2.5 py-1.5 text-[13px] text-ink outline-none hover:border-[#91a79c] focus:border-jade focus:ring-2 focus:ring-jade/15";
