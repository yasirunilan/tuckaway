import { importDeps } from "@/lib/import/deps";
import { handleCreateImport } from "@/lib/import/handlers";

// One insert, bounded by its 5-second backend timeout.
export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  return handleCreateImport(request, importDeps);
}
