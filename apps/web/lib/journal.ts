// Words for the journal, for pages of the server and of the browser.

import type { ArticleCard } from "./api";

export const KINDS: Record<ArticleCard["kind"], string> = { interview: "Interview", feature: "Featured collection", guide: "Guide", news: "News" };
export const articleDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "Draft");
