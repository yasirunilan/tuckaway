import { Button } from "@/components/button";
import { signOut } from "@/lib/auth/actions";

// Pages for the signed-in owner. This layout does not check the session: a
// layout cannot stop the page inside it from rendering, so the proxy guards
// the route and each page calls requireUser() next to what it reads.
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <header className="flex h-14 items-center justify-between border-b border-border px-4">
        <span className="font-serif text-wordmark font-medium">Tuckaway</span>
        {/* A form post, not a link: links are prefetched and can be opened from another site. */}
        <form action={signOut}>
          <Button type="submit" variant="text-muted">
            Sign out
          </Button>
        </form>
      </header>
      {children}
    </>
  );
}
