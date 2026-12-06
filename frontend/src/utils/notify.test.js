import { describe, it, expect, vi } from "vitest";
import { notify, inferType, NOTIFY_EVENT } from "./notify";

describe("notify", () => {
  it("treats failures and validation problems as errors, other messages as success", () => {
    expect(inferType("Failed to delete assessment")).toBe("error");
    expect(inferType("Unable to enter fullscreen. Please try again.")).toBe("error");
    expect(inferType("Problem already added")).toBe("error");
    expect(inferType("Rejudging scheduled. Refreshing results...")).toBe("success");
    expect(inferType("Assessment locked successfully.")).toBe("success");
  });

  it("dispatches an app-notify event with the message and type", () => {
    const seen = vi.fn();
    window.addEventListener(NOTIFY_EVENT, (e) => seen(e.detail));
    notify("Saved");
    notify("Something went wrong", "error");
    notify("");
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenNthCalledWith(1, { message: "Saved", type: "success" });
    expect(seen).toHaveBeenNthCalledWith(2, { message: "Something went wrong", type: "error" });
  });
});
