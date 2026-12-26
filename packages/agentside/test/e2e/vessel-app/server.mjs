import { spawn } from "node:child_process";
import { createServer } from "node:http";

import { proxy } from "@usenotra/agentside/node";

import { target, twins } from "./agentside.mjs";

const [mode = "start", ...flags] = process.argv.slice(2);
const { hostname, port } = new URL(target);
const args = ["node_modules/vessel-react/bin/vessel.mjs", mode, "--host", hostname, "--port", port, ...flags];
const server = createServer(proxy(twins, { target, onError: console.error }));

server.listen(process.env.PORT ?? 3000, () => {
  const vessel = spawn(process.execPath, args, { stdio: "inherit" });
  vessel.on("exit", (code) => process.exit(code ?? 1));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => vessel.kill(signal));
});
