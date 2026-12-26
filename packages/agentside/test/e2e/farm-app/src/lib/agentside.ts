import { agentside, fromHtml } from "@usenotra/agentside";

const target = `http://127.0.0.1:${process.env.PORT ?? 3000}`;

export const twins = agentside({
  siteUrl: "https://acme.dev",
  routes: {
    "/": "# Acme\n\nAcme sends invoices your customers actually pay.",
    "/[...path]": fromHtml({
      origins: [target],
      url: ({ path }) => `${target}${path}`,
    }),
  },
  skip: ["/api", "/docs", "/account", "/__farm"],
  llms: { title: "Acme", paths: ["/", "/pricing", "/blog/hello"] },
  linkHeader: false,
});
