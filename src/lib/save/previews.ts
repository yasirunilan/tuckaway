// The local preview of a chosen image is an object URL, which keeps the
// image's bytes in the page's memory until it is revoked. The draft that
// holds one can outlive the add sheet (a kept draft, a failed upload that
// comes back), and a saved image's row shows the same URL, so a preview is
// not let go when the sheet closes. It is let go when the image is removed
// from the draft, and every preview is let go when the page's shared state
// passes to another account, which drops the drafts and rows that held them.

export type PreviewKeeper = {
  /** Remember a preview made for a draft. */
  track(url: string): void;
  /** Let go of one preview, if it is one of ours. */
  release(url: string): void;
  /** Told the owner of the shared state whenever it may have changed. */
  ownerIs(owner: string | null): void;
};

export function previewKeeper(revoke: (url: string) => void): PreviewKeeper {
  const urls = new Set<string>();
  let current: string | null = null;
  return {
    track(url) {
      urls.add(url);
    },
    release(url) {
      if (urls.delete(url)) revoke(url);
    },
    ownerIs(owner) {
      // The first list of a visit keeps what was chosen while it loaded, as
      // the shared state does.
      if (current !== null && owner !== current) {
        for (const url of urls) revoke(url);
        urls.clear();
      }
      current = owner;
    },
  };
}
