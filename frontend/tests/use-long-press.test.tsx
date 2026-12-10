import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLongPress } from "@/hooks/use-long-press";

function Harness({ onLongPress, onClick }: { onLongPress: (key: string) => void; onClick: () => void }) {
  const bind = useLongPress(onLongPress);
  return (
    <div {...bind("a")} onClick={onClick}>
      item
    </div>
  );
}

function setup() {
  const onLongPress = vi.fn();
  const onClick = vi.fn();
  render(<Harness onLongPress={onLongPress} onClick={onClick} />);
  return { el: screen.getByText("item"), onLongPress, onClick };
}

// data-model.md "Long-press gesture" validation rules: ≥ 500 ms held, ≤ 10 px of movement.
describe("useLongPress", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires once after 500 ms and swallows the click that follows", () => {
    const { el, onLongPress, onClick } = setup();
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(499);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledExactlyOnceWith("a");
    fireEvent.pointerUp(el, { pointerId: 1 });
    fireEvent.click(el);
    expect(onClick).not.toHaveBeenCalled();
    // The next ordinary click goes through.
    fireEvent.click(el);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is a tap when released before 500 ms", () => {
    const { el, onLongPress, onClick } = setup();
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(300);
    fireEvent.pointerUp(el, { pointerId: 1 });
    fireEvent.click(el);
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("tolerates up to 10 px of movement, and cancels beyond it", () => {
    let { el, onLongPress } = setup();
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 16, clientY: 18 });
    vi.advanceTimersByTime(500);
    expect(onLongPress).toHaveBeenCalledTimes(1);

    document.body.innerHTML = "";
    ({ el, onLongPress } = setup());
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 10, clientY: 21 });
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("cancels when the browser takes over the touch for scrolling", () => {
    const { el, onLongPress } = setup();
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(el, { pointerId: 1 });
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("ignores secondary mouse buttons", () => {
    const { el, onLongPress } = setup();
    fireEvent.pointerDown(el, { pointerId: 1, button: 2, clientX: 10, clientY: 10 });
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });
});
