import type { LoadContext, PageProps } from "vessel-react"

export const prerender = true

export function generateStaticParams() {
  return [{ slug: "hello" }]
}

export function load({ params }: LoadContext<"slug">) {
  if (params.slug === "missing") throw new Response(null, { status: 404 })
  if (params.slug === "old") throw new Response(null, { status: 308, headers: { location: "/blog/hello" } })
  return { title: `Post ${params.slug}` }
}

export default function Post({ data }: PageProps<typeof load>) {
  return <main><title>{data.title}</title><h1>{data.title}</h1><p>Written for people.</p></main>
}
