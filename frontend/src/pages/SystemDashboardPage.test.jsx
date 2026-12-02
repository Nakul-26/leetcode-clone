import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getSystemStats: vi.fn(),
  getAuditLogs: vi.fn(),
  getBanner: vi.fn()
}));

vi.mock("../api", () => ({
  admin: {
    getSystemStats: api.getSystemStats,
    getAuditLogs: api.getAuditLogs
  },
  submissions: { getAnalytics: vi.fn() },
  system: { getBanner: api.getBanner }
}));

vi.mock("../components/LanguageStatsCard", () => ({ default: () => null }));

import SystemDashboardPage from "./SystemDashboardPage";

function renderAdminDashboard() {
  return render(
    <MemoryRouter>
      <SystemDashboardPage user={{ role: "admin" }} />
    </MemoryRouter>
  );
}

describe("SystemDashboardPage queue monitoring", () => {
  beforeEach(() => {
    api.getSystemStats.mockReset();
    api.getAuditLogs.mockReset();
    api.getBanner.mockReset();
    api.getBanner.mockResolvedValue({ data: { active: false } });
    api.getAuditLogs.mockResolvedValue({ data: [] });
  });

  it("shows ready, unacknowledged, consumer and capacity metrics per queue", async () => {
    api.getSystemStats.mockResolvedValue({
      data: {
        metrics: {},
        recentSubmissions: [],
        health: {},
        queueHealth: {
          available: true,
          sampledAt: "2026-12-02T12:00:00.000Z",
          readyLimit: 5000,
          queues: {
            bulk: { type: "classic", ready: 11, unacknowledged: 4, consumers: 2, consumerCapacity: 0.75 },
            interactive: { type: "classic", ready: 3, unacknowledged: 1, consumers: 20, consumerCapacity: 1 },
            bulkRetry: null,
            interactiveRetry: null,
            deadLetters: { type: "classic", ready: 0, unacknowledged: 0, consumers: 0, consumerCapacity: 0 }
          }
        }
      }
    });

    renderAdminDashboard();

    const bulkRow = await screen.findByText("Bulk");
    const row = bulkRow.closest("tr");
    expect(within(row).getByText("11")).toBeInTheDocument();
    expect(within(row).getByText("4")).toBeInTheDocument();
    expect(within(row).getByText("2")).toBeInTheDocument();
    expect(within(row).getByText("75%")).toBeInTheDocument();
    expect(screen.getByText("Interactive retry")).toBeInTheDocument();
    expect(screen.getByText(/ready-message limit 5,000/)).toBeInTheDocument();
  });

  it("shows the AMQP fallback notice and does not claim unknown queues are empty", async () => {
    api.getSystemStats.mockResolvedValue({
      data: {
        metrics: {},
        recentSubmissions: [],
        health: {},
        queueHealth: null,
        queueLength: null,
        dlqLength: null
      }
    });

    renderAdminDashboard();

    await waitFor(() => expect(screen.getByText(/Broker detail metrics are unavailable/)).toBeInTheDocument());
    const bulkRow = screen.getByText("Bulk").closest("tr");
    expect(within(bulkRow).getAllByText("—")).toHaveLength(5);
  });
});
