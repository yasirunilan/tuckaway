import type { Metadata } from "next";
import { Suspense } from "react";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Tuckaway" };

// Reads no cookies, so it stays static. The proxy sends a visitor who is
// already signed in to the home page.
export default function SignInPage() {
  return (
    <main className="mx-auto w-full px-6 pt-24 pb-10 md:w-[400px] md:px-0 md:pt-[20vh]">
      <p className="font-serif text-display font-medium">Tuckaway</p>
      <p className="mt-2 text-body-sm text-muted">Save it now, find it later.</p>
      {/* The form reads the address bar, which is only known at request time. */}
      <Suspense fallback={null}>
        <SignInForm />
      </Suspense>
    </main>
  );
}
