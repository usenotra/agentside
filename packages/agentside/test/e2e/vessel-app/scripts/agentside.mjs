import { cp, rm } from "node:fs/promises";

import { prerenderHtml } from "@usenotra/agentside/build";

await rm("site", { recursive: true, force: true });
await cp("dist", "site", { recursive: true });
await prerenderHtml({ dir: "site", siteUrl: "https://acme.dev", llms: { title: "Acme" } });
