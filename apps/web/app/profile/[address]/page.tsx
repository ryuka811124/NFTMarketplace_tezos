import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AccountView from "@/components/AccountView";
import type { Profile } from "@/lib/api";
import { shortAddr } from "@/lib/data";
import { apiGet } from "@/lib/server";

type Props = { params: Promise<{ address: string }> };

const load = async ({ params }: Props) => {
  const { address } = await params;
  return apiGet<{ profile: Profile }>(`/v1/profiles/${encodeURIComponent(address)}`);
};

export async function generateMetadata(props: Props): Promise<Metadata> {
  const found = await load(props).catch(() => null);
  return found ? { title: `${found.profile.displayName ?? shortAddr(found.profile.address)} | Terrastra` } : {};
}

export default async function Page(props: Props) {
  const found = await load(props);
  if (!found) notFound();
  return <AccountView profile={found.profile} />;
}
