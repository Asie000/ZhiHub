import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-[5px] border px-3 py-1.5 text-[13px] font-semibold leading-none transition-colors disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "border-jade bg-jade text-white hover:border-jade-deep hover:bg-jade-deep",
        secondary:
          "border-[var(--line-strong)] bg-white text-ink hover:border-[#91a79c] hover:bg-[var(--surface-soft)]",
        ghost:
          "border-transparent bg-transparent text-muted hover:bg-[var(--jade-soft)] hover:text-jade-deep",
        danger:
          "border-vermilion bg-vermilion text-white hover:border-[#9f3d23] hover:bg-[#9f3d23]",
        outlineDanger:
          "border-[#dfad9e] bg-white text-vermilion hover:bg-vermilion-soft"
      },
      size: {
        default: "min-h-9 px-3 text-[13px]",
        sm: "min-h-8 px-2.5 text-xs",
        icon: "h-9 w-9 px-0"
      }
    },
    defaultVariants: {
      variant: "default",
      size: "default"
    }
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = "Button";
