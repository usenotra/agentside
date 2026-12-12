import type { BenchmarkRow, BenchmarkVendor } from "../types/landing";

export const BENCHMARK_VENDORS: readonly BenchmarkVendor[] = [
  { label: "Agentside", logo: "/logo.svg" },
  { label: "agent-readable by Gauge", logo: "/gauge.svg" },
  { label: "Dualmark by Dodo Payments", logo: "/dodo-payments.svg" },
];

export const BENCHMARK_ROWS: readonly BenchmarkRow[] = [
  { scenario: "Agent gets a markdown page, cached", cells: ["2.12 µs", "2.47 µs (no cache)", "38.4 µs (no cache)"] },
  { scenario: "Agent gets a markdown page, cache off", cells: ["13.0 µs", "2.47 µs", "38.4 µs"], best: 1 },
  { scenario: "Agent detection", cells: ["146 to 157 ns", "296 to 321 ns", "531 to 538 ns"] },
  { scenario: "Browser request getting HTML", cells: ["1.70 µs", "2.47 µs", "1.97 µs"] },
  {
    scenario: "Agent hits a page whose render throws",
    cells: ["Serves the HTML page", "Request throws", "Request throws"],
  },
  { scenario: "Agent hits a page with no markdown version", cells: ["Serves the HTML page", "404", "404"] },
  {
    scenario: "Prerender twins to static files",
    cells: [
      { code: "agentside/build", after: ", fails the build on errors" },
      { code: "agent-readable build", after: ", from a static HTML export" },
      "Next.js static params only",
    ],
  },
];
