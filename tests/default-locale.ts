import { afterEach, beforeEach } from "vitest";

/**
 * Makes `locale` Intl's default locale for dates and times, for the tests of
 * the enclosing `describe` (or of the whole file, when called at its top).
 *
 * A browser's language does this in a browser, and the browser's own clock
 * style (src/lib/limits/browser-clock.ts) follows it: "19:00" in en-GB,
 * "7:00 PM" in en-US. Under vitest the default is the machine's own, from
 * LANG: en-NZ on the owner's Mac, en-US on a CI runner's C.UTF-8. So a test
 * that checks those words names the browser it stands for, and passes on
 * every machine (USE-197). A test can also stand for a machine whose locale
 * differs, to show that a date ignores it.
 */
export function defaultLocale(locale: string): void {
  const machine = Intl.DateTimeFormat;
  const machineDates = {
    toLocaleString: Date.prototype.toLocaleString,
    toLocaleDateString: Date.prototype.toLocaleDateString,
    toLocaleTimeString: Date.prototype.toLocaleTimeString,
  };
  const named = (locales: Intl.LocalesArgument): Intl.LocalesArgument => (locales === undefined || (Array.isArray(locales) && locales.length === 0) ? locale : locales);

  beforeEach(() => {
    function DateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
      return new machine(named(locales), options);
    }
    DateTimeFormat.prototype = machine.prototype;
    DateTimeFormat.supportedLocalesOf = machine.supportedLocalesOf;
    Intl.DateTimeFormat = DateTimeFormat as unknown as typeof Intl.DateTimeFormat;
    for (const [name, method] of Object.entries(machineDates)) {
      Object.defineProperty(Date.prototype, name, {
        configurable: true,
        writable: true,
        value(this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
          return method.call(this, named(locales), options);
        },
      });
    }
  });

  afterEach(() => {
    Intl.DateTimeFormat = machine;
    for (const [name, method] of Object.entries(machineDates)) {
      Object.defineProperty(Date.prototype, name, { configurable: true, writable: true, value: method });
    }
  });
}
