"use client";

import { mediaUrl } from "@/lib/media";
import { Avatar } from "./ui";

/** The picture an account chose, or colours made from its address. */
export function ProfilePicture({ address, url, size, className = "" }: { address: string; url?: string | null; size: number; className?: string }) {
  // Only pictures on IPFS, through our own proxy: any other host would learn who is looking.
  if (!url?.startsWith("ipfs://")) return <Avatar addr={address} size={size} className={className} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={mediaUrl(url, size * 2)} alt="" width={size} height={size} className={`rounded-full object-cover shrink-0 ring-1 ring-line-2 ${className}`} style={{ width: size, height: size }} />;
}
