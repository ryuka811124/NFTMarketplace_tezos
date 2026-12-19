import type { Metadata } from "next";
import { QuestsView } from "@/components/Play";

export const metadata: Metadata = { title: "Quests | Terrastra", description: "Quests across Terrastra, TERRACITY and Liquen Arena, with badges for your profile." };

export default function Page() {
  return <QuestsView />;
}
