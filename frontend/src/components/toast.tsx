import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode
} from "react";
import { cn } from "@/lib/utils";

type ToastTone = "info" | "success" | "error";
type ToastItem = { id: number; text: string; tone: ToastTone };

const ToastContext = createContext<{
  push: (text: string, tone?: ToastTone) => void;
}>({ push: () => undefined });

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const value = useMemo(
    () => ({
      push(text: string, tone: ToastTone = "info") {
        const id = Date.now() + Math.random();
        setItems((current) => [...current, { id, text, tone }]);
        window.setTimeout(() => {
          setItems((current) => current.filter((item) => item.id !== id));
        }, 3600);
      }
    }),
    []
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="fixed bottom-4 right-4 z-[80] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2">
        {items.map((item) => (
          <div
            key={item.id}
            className={cn(
              "rounded-[6px] border px-3.5 py-2.5 text-[13px] shadow-lift",
              item.tone === "success" &&
                "border-[#b9d6cb] bg-[#f3fbf7] text-jade-deep",
              item.tone === "error" &&
                "border-[#e5b7a8] bg-[#fff5f1] text-[#983d25]",
              item.tone === "info" &&
                "border-[#c7d5dc] bg-[#f5fafc] text-[#315b6c]"
            )}
            role="status"
          >
            {item.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
