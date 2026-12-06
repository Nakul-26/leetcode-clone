import { describe, it, expect } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import ToastHost from "./ToastHost";
import { notify } from "../utils/notify";

describe("ToastHost", () => {
  it("shows a notification, announces errors as alerts, and can be dismissed", () => {
    render(<ToastHost />);
    act(() => { notify("Failed to save"); });
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to save");
    act(() => { notify("Saved"); });
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    fireEvent.click(screen.getAllByLabelText("Dismiss notification")[0]);
    expect(screen.queryByText("Failed to save")).toBeNull();
  });
});
