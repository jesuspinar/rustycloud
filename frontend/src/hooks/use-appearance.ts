import { useSyncExternalStore } from "react";
import { appearance, type Choice } from "@/lib/appearance";

/** The appearance choice for this browser and its setter (feature 003, contract C5). */
export function useAppearance(): { choice: Choice; setChoice: (choice: Choice) => void } {
  const choice = useSyncExternalStore(appearance.subscribe, appearance.getChoice, () => "system" as const);
  return { choice, setChoice: appearance.setChoice };
}
