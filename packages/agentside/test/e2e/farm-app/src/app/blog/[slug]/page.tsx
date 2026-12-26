import type { PageProps } from "@farm.js/core";
import { notFound } from "@farm.js/core/navigation";

export default function Post({ params }: PageProps<"/blog/[slug]">) {
  if (params.slug === "missing") notFound();
  return (
    <main>
      <h1>Post {params.slug}</h1>
      <p>Written for people.</p>
    </main>
  );
}
