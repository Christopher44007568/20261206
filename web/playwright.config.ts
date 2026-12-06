import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 25_000,
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:18081",
    trace: "retain-on-failure",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: "cd .. && PORT=18081 go run ./cmd/server",
        url: "http://localhost:18081/api/health",
        reuseExistingServer: true,
        timeout: 20_000,
      },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } },
    },
  ],
});
