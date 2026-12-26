import type { RequestMiddlewareContext } from "@farm.js/core/middleware";

import { twins } from "../lib/agentside";

export const config = { exclude: ["/about"] };

export async function middleware(request: Request, context: RequestMiddlewareContext) {
  const page = new Response();
  const response = await twins.handle(request, async () => page);
  if (response !== page) return response;
  for (const [name, value] of page.headers) context.headers.set(name, value);
}
