"use client";

import { useCatalog } from "@/lib/catalog";

/** Shown when the API cannot be reached, so an empty page is not a mystery. */
export default function ApiNotice() {
  const { down, retry } = useCatalog();
  if (!down) return null;
  return (
    <div role="alert" className="bg-sand/15 text-sand text-sm px-4 py-2.5 text-center">
      The marketplace service is not answering, so collections and prices cannot load.{" "}
      <button onClick={retry} className="underline underline-offset-2 font-medium">
        Try again
      </button>
    </div>
  );
}
