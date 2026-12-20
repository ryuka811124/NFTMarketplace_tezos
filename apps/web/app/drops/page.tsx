import type { Metadata } from "next";
import DropsView from "@/components/DropsView";
import type { Drop } from "@/lib/data";
import { apiTry } from "@/lib/server";

export const metadata: Metadata = { title: "Drops | Terrastra" };

export default async function Page() {
  return <DropsView initial={await apiTry<{ drops: Drop[] }>("/v1/drops", 5)} />;
}
