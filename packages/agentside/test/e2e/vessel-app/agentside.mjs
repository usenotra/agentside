import { agentside, fromHtml } from "@usenotra/agentside";

export const target = process.env.VESSEL_TARGET ?? "http://127.0.0.1:3001";

export const twins = agentside({
  siteUrl: "https://acme.dev",
  routes: {
    "/": "# Acme\n\nHand-written for agents.",
    "/[...path]": fromHtml({
      origins: [target],
      url: ({ path }) => `${target}${path}`,
    }),
  },
  skip: ["/api", "/_bless"],
  llms: { title: "Acme", paths: ["/", "/pricing", "/blog/hello"] },
});
