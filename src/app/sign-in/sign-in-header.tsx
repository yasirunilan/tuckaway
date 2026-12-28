import { AppIcon } from "@/components/app-icon";

/**
 * The head of sign-in's column, the same on each of its steps (USE-315;
 * docs/DESIGN.md, A5's "Sign-in, and the steps that share its header"): the
 * app icon, the wordmark 16px below it, and the tagline. It stays where it is
 * while the form below it changes.
 */
export function SignInHeader() {
  return (
    <>
      <AppIcon size={48} className="block" />
      <p className="mt-4 font-serif text-display font-medium">Tuckaway</p>
      <p className="mt-2 text-body-sm text-muted">Save it now, find it later.</p>
    </>
  );
}
