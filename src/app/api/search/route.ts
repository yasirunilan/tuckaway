import { searchDeps } from "@/lib/search/deps";
import { handleSearch } from "@/lib/search/handlers";

// The worst case is a counter read (2 s), the embedding deadline (at most
// 5 s), two database calls (5 s each) and one batch of signed links (5 s).
// A query embedding that misses the deadline is still counted after the
// reply: at most 2 s + 10 s (LATE_EMBED_LIMIT_MS) + 5 s for the count, and
// `after` runs within this same limit.
export const maxDuration = 30;

// POST only. The query is personal data and must not travel in an address.
export async function POST(request: Request): Promise<Response> {
  return handleSearch(request, searchDeps);
}
