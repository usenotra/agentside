import type { ActionContext } from "vessel-react"

export function action({ formData }: ActionContext) {
  return new Response(null, { status: 303, headers: { location: `/pricing?plan=${formData.get("plan")}` } })
}

export default function Contact() {
  return <main><h1>Contact</h1><form method="post"><input name="plan" /><button>Send</button></form></main>
}
