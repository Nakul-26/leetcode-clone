import { describe, it, expect, vi } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import ConfirmHost from "./ConfirmHost";
import { confirmAction } from "../utils/confirmAction";

describe("ConfirmHost", () => {
  it("resolves true on confirm and false on cancel or Escape", async () => {
    render(<ConfirmHost />);
    let result;
    act(() => { result = confirmAction("Delete it?", { confirmLabel: "Delete", danger: true }); });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Delete it?");
    expect(screen.getByText("Cancel")).toHaveFocus();
    fireEvent.click(screen.getByText("Delete"));
    await expect(result).resolves.toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => { result = confirmAction("Again?"); });
    fireEvent.click(screen.getByText("Cancel"));
    await expect(result).resolves.toBe(false);

    act(() => { result = confirmAction("Esc?"); });
    fireEvent.keyDown(document, { key: "Escape" });
    await expect(result).resolves.toBe(false);
  });

  it("falls back to window.confirm when no host is mounted", async () => {
    const spy = vi.spyOn(window, "confirm").mockReturnValue(true);
    await expect(confirmAction("Plain?")).resolves.toBe(true);
    expect(spy).toHaveBeenCalledWith("Plain?");
    spy.mockRestore();
  });
});
