import type { BenchmarkRow, BenchmarkVendor } from "../types/landing";

export const BENCHMARK_VENDORS: readonly BenchmarkVendor[] = [
  { label: "Agentside", logo: "/logo.svg" },
  { label: "agent-readable by Gauge", logo: "/gauge.png" },
  { label: "Dualmark by Dodo Payments", logo: "/dodo-payments.svg" },
];

export const BENCHMARK_ROWS: readonly BenchmarkRow[] = [
  { scenario: "Agent gets a markdown page, cached", cells: ["2.35 µs", "1.97 µs (no cache)", "38.5 µs (no cache)"], best: 1 },
  { scenario: "Agent gets a markdown page, cache off", cells: ["11.0 µs", "1.97 µs", "38.5 µs"], best: 1 },
  { scenario: "Agent detection, browser visitor", cells: ["189 ns", "351 ns", "616 ns"] },
  { scenario: "Agent detection, ChatGPT-User", cells: ["167 ns", "152 ns", "113 ns"], best: 2 },
  { scenario: "Browser request getting HTML", cells: ["1.18 µs", "2.48 µs", "1.92 µs"] },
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
