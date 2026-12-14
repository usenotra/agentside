import type { BenchmarkRow, BenchmarkVendor } from "../types/landing";

export const BENCHMARK_VENDORS: readonly BenchmarkVendor[] = [
  { label: "Agentside", logo: "/logo.svg" },
  { label: "agent-readable by Gauge", logo: "/gauge.png" },
  { label: "Dualmark by Dodo Payments", logo: "/dodo-payments.svg" },
];

export const BENCHMARK_ROWS: readonly BenchmarkRow[] = [
  { scenario: "Agent gets a markdown page, cached", cells: ["1.98 µs", "2.09 µs (no cache)", "37.1 µs (no cache)"] },
  { scenario: "Agent gets a markdown page, cache off", cells: ["11.4 µs", "2.09 µs", "37.1 µs"], best: 1 },
  { scenario: "Agent detection", cells: ["173 to 179 ns", "301 to 330 ns", "538 to 601 ns"] },
  { scenario: "Browser request getting HTML", cells: ["1.68 µs", "2.33 µs", "1.83 µs"] },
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
