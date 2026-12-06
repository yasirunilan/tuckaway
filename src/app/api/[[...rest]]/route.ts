import { NOT_FOUND_BODY } from "@/lib/auth/routes";

// Every endpoint address no other route has. A program calling one gets a
// status code and the JSON body every other "not here" gets, not the
// not-found page. The proxy has already answered a signed-out caller with a
// 401. It reads nothing, so it answers the same whoever asks.

function notFound(): Response {
  return Response.json(NOT_FOUND_BODY, { status: 404, headers: { "cache-control": "private, no-store" } });
}

export const GET = notFound;
export const HEAD = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
export const OPTIONS = notFound;
