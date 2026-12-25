import { parseArgs } from "node:util";

import { check, formatReport } from "./build.js";
import type { CheckOptions } from "./types.js";

const USAGE = `Usage: agentside check <url> [options]

Checks that a live site serves markdown twins to agents and HTML to browsers.

Options:
  --path <path>      Page path to check, repeatable (default: the URL's path)
  --llms             Check the pages listed in /llms.txt
  --limit <n>        Maximum pages to check with --llms (default: 20)
  --header <h>       Extra request header as "Name: value", repeatable
  --agent <ua>       User-Agent for the agent check (default: OAI-SearchBot)
  --no-agent         Skip the agent user-agent check
  --no-headings      Skip comparing HTML and markdown headings
  --timeout <ms>     Per-request timeout (default: 10000)
  --json             Print the report as JSON
  -h, --help         Show this help
`;

function headers(values: readonly string[]) {
  const entries = values.map((value) => {
    const index = value.indexOf(":");
    if (index <= 0 || value.slice(0, index).trim() === "") throw new Error(`agentside: invalid --header "${value}", expected "Name: value"`);
    return [value.slice(0, index).trim(), value.slice(index + 1).trim()] as const;
  });
  return Object.fromEntries(entries);
}

function positive(value: string | undefined, flag: string) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`agentside: ${flag} must be a positive integer`);
  return number;
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      path: { type: "string", multiple: true },
      llms: { type: "boolean" },
      limit: { type: "string" },
      header: { type: "string", multiple: true },
      agent: { type: "string" },
      "no-agent": { type: "boolean" },
      "no-headings": { type: "boolean" },
      timeout: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, url] = positionals;
  if (values.help || command !== "check" || !url || positionals.length !== 2) {
    (values.help ? process.stdout : process.stderr).write(USAGE);
    return values.help ? 0 : 2;
  }
  const limit = positive(values.limit, "--limit");
  const timeoutMs = positive(values.timeout, "--timeout");
  const options: CheckOptions = {
    ...(values.llms ? { paths: "llms" as const } : values.path ? { paths: values.path } : {}),
    ...(limit ? { limit } : {}),
    ...(values.header ? { headers: headers(values.header) } : {}),
    ...(values.agent !== undefined ? { agent: values.agent } : {}),
    ...(values["no-agent"] ? { agent: false as const } : {}),
    ...(values["no-headings"] ? { headings: false } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
  };
  const report = await check(url, options);
  process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.ok ? 0 : 1;
}
