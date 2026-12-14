import type { BenchmarkRow, BenchmarkVendor } from "../types/landing";

export const BENCHMARK_VENDORS: readonly BenchmarkVendor[] = [
  { label: "Agentside", logo: "/logo.svg" },
  { label: "agent-readable by Gauge", logo: "/gauge.png" },
  { label: "Dualmark by Dodo Payments", logo: "/dodo-payments.svg" },
];

export const BENCHMARK_ROWS: readonly BenchmarkRow[] = [
  { scenario: "Agent gets a markdown page, cached", cells: ["1.99 µs", "2.07 µs (no cache)", "38.6 µs (no cache)"] },
  { scenario: "Agent gets a markdown page, cache off", cells: ["10.1 µs", "2.07 µs", "38.6 µs"], best: 1 },
  { scenario: "Agent detection", cells: ["171 to 182 ns", "305 to 333 ns", "534 to 590 ns"] },
  { scenario: "Browser request getting HTML", cells: ["1.42 µs", "2.36 µs", "1.83 µs"] },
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
