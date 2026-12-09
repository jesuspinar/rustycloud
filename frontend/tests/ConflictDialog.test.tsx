import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConflictDialog } from "@/components/ConflictDialog";

describe("ConflictDialog", () => {
  it("names the item and offers replace, keep both and skip", async () => {
    const onChoose = vi.fn();
    render(<ConflictDialog open name="report.pdf" remaining={0} onChoose={onChoose} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("report.pdf");
    expect(screen.queryByLabelText(/Apply to/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Keep both" }));
    expect(onChoose).toHaveBeenLastCalledWith("keep_both", false);
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(onChoose).toHaveBeenLastCalledWith("replace", false);
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(onChoose).toHaveBeenLastCalledWith("skip", false);
  });

  it("can apply the choice to the remaining conflicts of a batch", async () => {
    const onChoose = vi.fn();
    render(<ConflictDialog open name="a.txt" remaining={3} onChoose={onChoose} />);
    await userEvent.click(screen.getByLabelText("Apply to the 3 other conflicts"));
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(onChoose).toHaveBeenLastCalledWith("replace", true);
  });

  it("treats closing the dialog as skip", async () => {
    const onChoose = vi.fn();
    render(<ConflictDialog open name="a.txt" remaining={0} onChoose={onChoose} />);
    await userEvent.keyboard("{Escape}");
    expect(onChoose).toHaveBeenLastCalledWith("skip", false);
  });

  it("explains that replacing a moved or copied item keeps the old one in the trash", () => {
    render(<ConflictDialog open name="a.txt" remaining={0} onChoose={vi.fn()} replaceGoesToTrash />);
    expect(screen.getByRole("dialog")).toHaveTextContent(/trash/i);
  });
});
