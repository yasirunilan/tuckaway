/**
 * The item page while its item loads, with a bar in the title's place: every
 * way in but a tap on a row with its heading (USE-313). Look A's moment 9
 * (USE-312): after 300ms a band crosses each bar (`.loading-bar` in
 * src/app/globals.css).
 */
export function ItemSkeleton() {
  return (
    <section aria-busy="true" className="px-4 pt-6 md:px-0">
      <p role="status" className="sr-only">
        Loading this item…
      </p>
      <div aria-hidden="true" className="flex flex-col">
        <span className="loading-bar h-[22px] w-[70%] bg-sunken" />
        <span className="loading-bar mt-3 h-2.5 w-2/5 bg-sunken" />
        <span className="loading-bar mt-8 h-3.5 w-full bg-sunken" />
        <span className="loading-bar mt-2.5 h-3.5 w-3/5 bg-sunken" />
      </div>
    </section>
  );
}
