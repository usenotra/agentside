export function GET(request: Request) {
  return Response.json({ url: request.url })
}

export async function POST(request: Request) {
  const headers = new Headers({ "content-type": "text/plain" })
  headers.append("set-cookie", "a=1")
  headers.append("set-cookie", "b=2")
  return new Response(String((await request.arrayBuffer()).byteLength), { headers })
}
