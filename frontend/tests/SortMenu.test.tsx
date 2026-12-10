import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { SortMenu } from "@/components/SortMenu";
import { DEFAULT_SORT, type SortState } from "@/lib/file-sort";

function Harness({ onChange }: { onChange: (s: SortState) => void }) {
  const [sort, setSort] = useState<SortState>(DEFAULT_SORT);
  return (
    <SortMenu
      sort={sort}
      onChange={(s) => {
        onChange(s);
        setSort(s);
      }}
    />
  );
}

describe("SortMenu (FR-007, contract §3)", () => {
  it("names the current order and changes key and direction", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const button = screen.getByRole("button", { name: "Sort: Name, ascending" });

    await userEvent.click(button);
    let menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitemradio").map((m) => m.textContent)).toEqual(["Name", "Size", "Modified", "Ascending", "Descending"]);
    expect(within(menu).getByRole("menuitemradio", { name: "Name" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: "Size" }));
    expect(onChange).toHaveBeenLastCalledWith({ key: "size", dir: 1 });

    await userEvent.click(screen.getByRole("button", { name: "Sort: Size, ascending" }));
    menu = await screen.findByRole("menu");
    await userEvent.click(within(menu).getByRole("menuitemradio", { name: "Descending" }));
    expect(onChange).toHaveBeenLastCalledWith({ key: "size", dir: -1 });
    expect(screen.getByRole("button", { name: "Sort: Size, descending" })).toBeInTheDocument();
  });
});
