import { useState } from "react"

export default function Pricing() {
  const [seats, setSeats] = useState(1)
  return (
    <main>
      <title>Pricing</title>
      <h1>Pricing</h1>
      <table>
        <thead><tr><th>Plan</th><th>Price</th></tr></thead>
        <tbody><tr><td>Pro</td><td>$20</td></tr></tbody>
      </table>
      <button onClick={() => setSeats(seats + 1)}>{seats} seats</button>
    </main>
  )
}
