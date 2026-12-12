import type { BenchmarkRow, BenchmarkVendor } from "../types/landing";

export const BENCHMARK_VENDORS: readonly BenchmarkVendor[] = [
  { label: "Agentside", logo: "/logo.svg" },
  { label: "agent-readable by Gauge", logo: "/gauge.png" },
  { label: "Dualmark by Dodo Payments", logo: "/dodo-payments.svg" },
];

export const BENCHMARK_ROWS: readonly BenchmarkRow[] = [
  { scenario: "Agent gets a markdown page, cached", cells: ["2.05 µs", "2.13 µs (no cache)", "37.4 µs (no cache)"] },
  { scenario: "Agent gets a markdown page, cache off", cells: ["11.8 µs", "2.13 µs", "37.4 µs"], best: 1 },
  { scenario: "Agent detection", cells: ["181 to 193 ns", "333 to 346 ns", "532 to 568 ns"] },
  { scenario: "Browser request getting HTML", cells: ["1.74 µs", "2.39 µs", "1.83 µs"] },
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
