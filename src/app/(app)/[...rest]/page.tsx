import { notFound } from "next/navigation";

// Every address no other route answers. Without this, an unknown address
// would fall outside both root layouts and get a bare page with no way home.
// Here it gets the signed-in area's not-found page, top bar included. The
// proxy has already sent a signed-out visitor to sign-in, and this page reads
// nothing.
export default function UnknownAddress() {
  notFound();
}
