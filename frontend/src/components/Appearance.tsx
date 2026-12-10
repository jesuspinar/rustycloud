import { Monitor, Moon, Sun, SunMoon, type LucideIcon } from "lucide-react";
import { useId } from "react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useAppearance } from "@/hooks/use-appearance";
import type { Choice } from "@/lib/appearance";

const OPTIONS: { value: Choice; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "Match device", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Settings section: light, dark, or follow the device; applies at once (feature 003, contract C6). */
export function Appearance() {
  const { choice, setChoice } = useAppearance();
  const titleId = useId();
  const idPrefix = useId();

  return (
    <section aria-labelledby={titleId} className="grid gap-3">
      <div>
        <h2 id={titleId} className="flex items-center gap-2 font-semibold">
          <SunMoon className="size-4" aria-hidden /> Appearance
        </h2>
        <p className="text-sm text-muted-foreground">Applies to this browser only.</p>
      </div>
      <RadioGroup
        aria-labelledby={titleId}
        value={choice}
        onValueChange={(value) => setChoice(value as Choice)}
        className="max-w-md gap-2 sm:grid-cols-3"
      >
        {OPTIONS.map(({ value, label, icon: Icon }) => {
          const id = `${idPrefix}-${value}`;
          return (
            <div
              key={value}
              className="flex min-h-11 items-center gap-3 rounded-lg border px-3 has-[[aria-checked=true]]:border-primary has-[[aria-checked=true]]:bg-accent"
            >
              <RadioGroupItem value={value} id={id} />
              <Label htmlFor={id} className="min-h-11 flex-1 cursor-pointer gap-2 font-normal">
                <Icon className="size-4 text-muted-foreground" aria-hidden />
                {label}
              </Label>
            </div>
          );
        })}
      </RadioGroup>
    </section>
  );
}
