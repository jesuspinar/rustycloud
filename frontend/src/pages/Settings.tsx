import { AppPasswords } from "@/components/AppPasswords";

/** Account settings. The change-password section follows with Story 3 (T073). */
export function Settings() {
  return (
    <div className="grid max-w-3xl gap-8">
      <h1 className="text-lg font-semibold">Settings</h1>
      <AppPasswords />
    </div>
  );
}
