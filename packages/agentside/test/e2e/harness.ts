import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

export const EFFECT = "4.1.2";
export const BROWSER = { "user-agent": "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36", accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
export const CLAUDE_CODE = "Claude-User (claude-code/2.1.3; +https://support.anthropic.com/)";
export const run = promisify(execFile);

const PACKAGE = join(import.meta.dir, "..", "..");

export async function packAgentside(tarball: string) {
  await run("bun", ["run", "build"], { cwd: PACKAGE });
  await run("bun", ["pm", "pack", "--filename", tarball], { cwd: PACKAGE });
}

export async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function startServer(command: string[], options: { cwd: string; env: Record<string, string>; ready: string }) {
  const child = Bun.spawn(command, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdout: "pipe", stderr: "pipe" });
  for (let attempt = 0; attempt < 150; attempt++) {
    if (child.exitCode !== null) break;
    if (await fetch(options.ready).then((response) => response.ok, () => false)) return child;
    await Bun.sleep(100);
  }
  child.kill("SIGTERM");
  const output = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  throw new Error(`${command.join(" ")} did not start:\n${output.join("\n")}`);
}

export type Running = Awaited<ReturnType<typeof startServer>>;

export function stop(child: Running) {
  if (child.exitCode === null) child.kill("SIGTERM");
  return child.exited;
}
