import type { Metadata } from "next";
import { SetsView } from "@/components/Play";

export const metadata: Metadata = { title: "Sets | Terrastra", description: "Season sets of game items: what you hold, what is missing and what it costs." };

export default function Page() {
  return <SetsView />;
}
