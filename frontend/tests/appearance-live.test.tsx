import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { appearance } from "@/lib/appearance";
import { fireDeviceChange, setDeviceDark } from "./helpers";

afterEach(() => {
  appearance.stop();
  vi.unstubAllGlobals();
});

/** A page with typed input and an open dialog, counting how often it mounts. */
function Page({ onMount }: { onMount: () => void }) {
  useEffect(onMount, [onMount]);
  return (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Rename</DialogTitle>
        <DialogDescription>Pick a new name.</DialogDescription>
        <Input aria-label="New name" />
      </DialogContent>
    </Dialog>
  );
}

it("switches appearance on a device change without disturbing the page (FR-005, US1 scenario 3)", async () => {
  setDeviceDark(false);
  appearance.start();
  const onMount = vi.fn();
  render(<Page onMount={onMount} />);
  await userEvent.type(screen.getByLabelText("New name"), "holiday.jpg");

  fireDeviceChange(true);

  expect(document.documentElement).toHaveClass("dark");
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByLabelText("New name")).toHaveValue("holiday.jpg");
  expect(onMount).toHaveBeenCalledTimes(1);
});
