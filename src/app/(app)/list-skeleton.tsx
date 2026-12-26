import { SectionLabel } from "./item-row";

/**
 * What home shows while the list loads: a search box and six rows, each the
 * shape of the real one and with the same side padding, so nothing moves
 * when the list arrives. After 300ms a band crosses each bar (`.loading-bar`,
 * look A's moment 9).
 */
export function ListSkeleton() {
  return (
    <section aria-busy="true">
      <p role="status" className="sr-only">
        Loading your items…
      </p>
      {/* Stands in for the search box, so the list does not move when the box arrives. Sized in rem, as the box is. */}
      <div aria-hidden="true" className="px-4 pt-3 md:px-0">
        <div className="loading-bar h-[3.25rem] rounded-control bg-sunken" />
      </div>
      <SectionLabel />
      <ul aria-hidden="true">
        {Array.from({ length: 6 }, (_unused, row) => (
          <li key={row} className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-3">
            <div className="flex flex-1 flex-col gap-2.5">
              <span className="loading-bar h-3.5 w-3/5 bg-sunken" />
              <span className="loading-bar h-2.5 w-[35%] bg-sunken" />
            </div>
            <span className="loading-bar size-[56px] shrink-0 rounded-control bg-sunken" />
          </li>
        ))}
      </ul>
    </section>
  );
}
