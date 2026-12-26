import { Suspense, use } from "react"
import type { PageProps } from "vessel-react"

export const stream = true

export function load() {
  return { late: new Promise<string>((resolve) => setTimeout(() => resolve("arrived"), 700)) }
}

function Late({ value }: { value: Promise<string> }) {
  return <p>{use(value)}</p>
}

export default function Live({ data }: PageProps<typeof load>) {
  return <main><h1>Live</h1><Suspense fallback={<p>waiting</p>}><Late value={data.late} /></Suspense></main>
}
