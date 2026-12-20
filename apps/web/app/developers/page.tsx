import type { Metadata } from "next";
import DevelopersView from "@/components/DevelopersView";

export const metadata: Metadata = { title: "Developers · Terrastra", description: "Read Terrastra's collections, items, prices and activity through the API, a live stream and signed webhooks." };

export default function DevelopersPage() {
  return <DevelopersView />;
}
