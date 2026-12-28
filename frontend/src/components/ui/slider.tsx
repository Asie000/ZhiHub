import * as SliderPrimitive from "@radix-ui/react-slider";
import { cn } from "@/lib/utils";

export function Slider({
  className,
  ...props
}: SliderPrimitive.SliderProps) {
  return (
    <SliderPrimitive.Root
      className={cn(
        "relative flex h-5 w-full touch-none select-none items-center",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1.5 grow overflow-hidden rounded-full bg-[#d9e2dc]">
        <SliderPrimitive.Range className="absolute h-full bg-jade" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="block h-4 w-4 rounded-full border-2 border-jade bg-white shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-jade/25" />
    </SliderPrimitive.Root>
  );
}
