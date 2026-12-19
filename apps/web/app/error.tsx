"use client";

import { useEffect } from "react";
import { report } from "@/lib/report";

export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => report(error), [error]);
  return (
    <div className="mx-auto max-w-xl px-4 pt-24 text-center">
      <h1 className="display text-4xl font-bold">This page could not load</h1>
      <p className="text-muted mt-3">The marketplace service did not answer. Nothing happened to your wallet or your items.</p>
      <button className="btn btn-primary h-12 px-6 mt-8" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
