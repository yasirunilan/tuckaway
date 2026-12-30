"use client";

import { useCallback, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, ROW_BUTTON } from "@/components/button";
import { BlockedIcon, InfoIcon, PlusIcon } from "@/components/icons";
import { hasPolicyLink, NO_POLICY_LINKS, PolicyLinksLine } from "@/components/policy-link";
import { BUSY_TOKENS_TEXT } from "@/lib/auth/busy-words";
import { SIGN_OUT_PATH } from "@/lib/auth/routes";
import { initialSecondStepScreen, secondStepReducer, type SecondStepScreen } from "@/lib/auth/second-step-screen";
import type { SecondStepStatus } from "@/lib/auth/second-step-state";
import type { PolicyLinks } from "@/lib/auth/sign-up-settings";
import { activeTokenCount } from "@/lib/auth/sign-out-everywhere";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { savedAt } from "@/lib/items/detail-view";
import { relativeTime } from "@/lib/items/time";
import { emptyKept, workerHearsOfCookies } from "@/lib/share/sign-out";
import { callServer } from "@/lib/tokens/call";
import { createToken, listTokens, revokeToken } from "@/lib/tokens/manage";
import {
  atLimit,
  initialTokenScreen,
  labelProblem,
  orderTokens,
  tokenScreenReducer,
  type CreateError,
  type TokenScreenAction,
  type TokenScreenState,
} from "@/lib/tokens/screen";
import type { BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";
import type { MyLimits } from "@/lib/limits/limits";
import type { SkipAiSection } from "@/lib/settings/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { InstallSection } from "../install-guidance";
import { ExportSection } from "./export-section";
import { ImportSection, useUnfinishedImport } from "./import-section";
import { KeptLine } from "./kept-line";
import { LimitsLoading, LimitsSection } from "./limits-section";
import { MetaPart } from "../item-row";
import { ReviewAccountLine } from "../review-account-line";
import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { useSave } from "../save-provider";
import { StaleNotice } from "../stale-notice";
import { ErrorLine, SignedOutLine, SignInAgain } from "./messages";
import { NewItems, NewItemsHeading, SettingLoading } from "./new-items";
import { SecondStep, SecondStepLoading, type AccountChangedWhat } from "./second-step";
import { SECTION, SECTION_HEADING } from "./section-styles";
import { DeleteAccountBlock } from "./delete-account-block";
import { SignOutEverywhere, SignOutEverywhereLoading } from "./sign-out-everywhere";
import { TokenSheet } from "./token-sheet";

// The settings page below the top bar: the "What's sent to an AI provider"
// section (./new-items.tsx), "Save from other apps" (see
// ../install-guidance.tsx), the capture-token section, the "Sign-in" section
// (./second-step.tsx, USE-49) and the account section. The wording and
// measurements are in docs/DESIGN.md, "Settings and capture tokens", and the
// footer's links in "Policy links (USE-169)". The rules for the token section
// are in src/lib/tokens/screen.ts; this draws them and makes the calls.
//
// A label is text the owner typed, so it is drawn only as a text node inside
// `bdi`, never in an attribute. A plain token is drawn only by the sheet, and
// only while the sheet is on its token step.

/**
 * In place of "Create a token" for the shared review account, which the
 * database refuses any token (USE-110, docs/DESIGN.md "Review account"). The
 * owner's approved words. The sheet's refusal is in ./token-sheet.tsx.
 */
export const REVIEW_TOKENS_LINE = "Capture tokens are turned off for this shared review account. With any other account, you can create them here.";

const never = () => () => {};
const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** The server's time zone for the first render, which must repeat the server's text; the device's own after that. */
function useTimeZone(): string | undefined {
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return inBrowser ? undefined : "UTC";
}

function PageHeading() {
  return <h1 className="px-4 pt-6 font-serif text-heading font-medium md:px-0">Settings</h1>;
}

function Intro() {
  return (
    <>
      {/* Focused, without an outline, after "See your capture tokens" in the sign-out-everywhere sheet, and on the review account after "Try again" (USE-250). */}
      <h2 id="tokens-heading" tabIndex={-1} className={`outline-none ${SECTION_HEADING}`}>
        Capture tokens
      </h2>
      <div className="px-4 md:px-0">
        <p className="mt-4 text-body-sm text-muted">
          A capture token lets a device, such as an iPhone Shortcut, save to Tuckaway without signing in. A token can add items and nothing else. It cannot read anything.
        </p>
        {/* No number: the account's daily limit is shown under Limits, from the server (USE-102). */}
        <p className="mt-2 text-meta text-muted">Items saved with a token count towards “New items today”, under Limits.</p>
      </div>
    </>
  );
}

/**
 * "Sign out" stays a form post: a link can be prefetched, or opened from
 * another site. A plain one to the sign-out route, not a server action, so it
 * works while Tuckaway is busy (USE-162; src/lib/auth/sign-out.ts). It also
 * deletes this device's import records, whoever's (threat 106; the
 * coordinator's decision of 6 Dec 2026): file names can say something
 * private, and the next person to use the browser is not the owner.
 *
 * What this phone keeps for the account to be saved later goes only once the
 * sign-out has happened (USE-389; the product owner's decision of 29 December
 * 2026). Pressed with no connection, or answered with an error, the person is
 * still signed in, and what is kept waits for that connection. The route's
 * reply sets a marker, and on it the share worker empties the phone and clears
 * the import records again, with no page open. The sign-in page does both too.
 *
 * In a browser that can't wake the worker for a cookie, nothing would do it if
 * Tuckaway is closed straight after, so there it goes at the press, also with
 * no connection. `owner` is null while the page is read.
 */
function SignOutButton({ owner }: { owner: string | null }) {
  return (
    <form
      method="post"
      action={SIGN_OUT_PATH}
      onSubmit={() => {
        // The marker first, so a tab that is importing writes no record back after the clear.
        markSignedOut(Date.now());
        void clearAllImportRecords();
        if (!workerHearsOfCookies()) void emptyKept(owner, true);
      }}
    >
      <button type="submit" className={ROW_BUTTON}>
        Sign out
      </button>
    </form>
  );
}

/**
 * The account row, with how many shares wait on this phone below it, if any
 * do (USE-402). Then "Sign out everywhere" (USE-48) and "Delete account"
 * (USE-105), on lines of their own. The shared review account (USE-110) has a
 * line in place of "Delete account".
 */
function Account({ owner, email, everywhere, reviewAccount = false }: { owner: string | null; email: ReactNode; everywhere: ReactNode; reviewAccount?: boolean }) {
  return (
    <section aria-labelledby="account-heading" className={SECTION}>
      <h2 id="account-heading" className={SECTION_HEADING}>
        Account
      </h2>
      {/* Narrower than about 320px, at a large text size, the button drops below the address. */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 md:px-0">
        <div className="min-w-0 flex-1 basis-48 text-body-sm text-muted">{email}</div>
        <SignOutButton owner={owner} />
      </div>
      {owner === null ? null : <KeptLine owner={owner} />}
      {everywhere}
      <DeleteAccountBlock reviewAccount={reviewAccount} />
    </section>
  );
}

/**
 * The footer after "Delete account": a hairline, then the links to the
 * privacy policy and the terms (USE-169). No heading: it is not a setting,
 * and each link says where it goes. Nothing at all when neither is set.
 */
function PolicyFooter({ links }: { links: PolicyLinks }) {
  if (!hasPolicyLink(links)) return null;
  return (
    <div className="mt-10 border-t border-border">
      <PolicyLinksLine links={links} className="mt-2 px-4 md:px-0" />
    </div>
  );
}

/** "See your capture tokens": the token section's heading comes to the top of the screen and takes focus. */
function showTokens() {
  const heading = document.getElementById("tokens-heading");
  heading?.scrollIntoView({ block: "start" });
  heading?.focus({ preventScroll: true });
}

/** While the page is read: the fixed text, then stand-ins. "Sign out" already works, and so do the policy links. */
export function SettingsLoading({ policyLinks = NO_POLICY_LINKS }: { policyLinks?: PolicyLinks }) {
  return (
    <>
      <PageHeading />
      <section aria-labelledby="new-items-heading" aria-busy="true" className="mt-6">
        <NewItemsHeading className={SECTION_HEADING} />
        <SettingLoading />
      </section>
      <InstallSection />
      <ImportSection unfinished={null} headingClassName={SECTION_HEADING} />
      <ExportSection headingClassName={SECTION_HEADING} />
      <LimitsLoading headingClassName={SECTION_HEADING} />
      <section aria-labelledby="tokens-heading" aria-busy="true" className={SECTION}>
        <Intro />
        <p role="status" className="sr-only">
          Loading your tokens…
        </p>
        <div aria-hidden="true">
          <div className="mx-4 mt-4 h-[3.25rem] rounded-control bg-sunken md:mx-0 md:w-48" />
          <ul className="mt-6 divide-y divide-border border-t border-border">
            {[0, 1].map((row) => (
              <li key={row} className="flex min-h-16 items-center px-4 py-3.5 md:px-0">
                <div className="flex flex-1 flex-col gap-2.5">
                  <span className="h-3.5 w-3/5 bg-sunken" />
                  <span className="h-2.5 w-[35%] bg-sunken" />
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <SecondStepLoading headingClassName={SECTION_HEADING} />
      <Account owner={null} email={<span aria-hidden="true" className="block h-3.5 w-3/5 bg-sunken" />} everywhere={<SignOutEverywhereLoading />} />
      <PolicyFooter links={policyLinks} />
    </>
  );
}

type SettingsScreenProps = {
  /** Whose settings these are, from the server. Every call the page makes names them. */
  owner: string;
  email: string | null;
  /** Null when the list could not be read. */
  initial: TokenSummary[] | null;
  /** "Don't analyze new items", or null when it could not be read. */
  skipAiByDefault: boolean | null;
  /** Whether search sends what is typed to the AI provider (`searchSendsQueries`). */
  searchSendsQueries: boolean;
  /** Whether the authenticator app is on, or null when it could not be read (USE-49). */
  secondStep: SecondStepStatus | null;
  /** When this session's email sign-in happened, or null when not known: a setup asks for a recent one. */
  signedInAt: number | null;
  serverNow: number;
  /** The account's item limits (USE-102), or null when they could not be read. */
  limits?: MyLimits | null;
  /** The daily AI ceilings as the server saw them (USE-100). Null when they could not be read: no notice. */
  budget?: BudgetStatus | null;
  /** The image allowance as the server saw it (USE-166). Null when it could not be read: no row and no notice. */
  dataBudget?: DataBudget | null;
  /** The policy pages' addresses (USE-169), from the deployment's settings. Nothing about the account. */
  policyLinks?: PolicyLinks;
  /** This Tuckaway's contact address for "Lost your authenticator app?" (USE-221), from the deployment's settings; null when it has none. */
  contactEmail?: string | null;
  /** Whether this is the shared review account (USE-110): a line takes the place of each control the database refuses it. */
  reviewAccount?: boolean;
  /** For tests: the state to start from. In the app it always starts from `initial`. */
  state?: TokenScreenState;
  /** For tests: the "What's sent to an AI provider" section's state to start from. */
  skipAiState?: SkipAiSection;
  /** For tests: the "Sign out everywhere" sheet as it is drawn at a given moment. */
  everywhereState?: Parameters<typeof SignOutEverywhere>[0]["initial"];
  /** For tests: whether this device holds an unfinished import. In the app it is read from the device. */
  importOnDevice?: boolean;
  /** For tests: the "Sign-in" section as it is drawn at a given moment. */
  secondStepState?: SecondStepScreen;
  /** For tests: whether this is a phone. In the app it is read from the device. */
  phone?: boolean;
};

/** The settings, or the out-of-date notice in their place. */
export function SettingsScreen(props: SettingsScreenProps) {
  const { state } = useSave();
  // Kept here, above the screen that goes: "Sign out everywhere" found out, and must never look like it worked.
  const [notSignedOut, setNotSignedOut] = useState(false);
  // The same for the authenticator app: what was not done.
  const [authenticator, setAuthenticator] = useState<AccountChangedWhat>(null);
  // The notice takes the whole screen down, the sheet and anything it held with it.
  return state.stale ? (
    <StaleNotice notSignedOut={notSignedOut} authenticator={authenticator} />
  ) : (
    <Settings {...props} onEverywhereRefused={() => setNotSignedOut(true)} onAuthenticatorRefused={setAuthenticator} />
  );
}

function Settings({
  owner,
  email,
  initial,
  skipAiByDefault,
  searchSendsQueries,
  secondStep,
  signedInAt,
  serverNow,
  limits,
  budget = null,
  dataBudget = null,
  policyLinks = NO_POLICY_LINKS,
  contactEmail = null,
  reviewAccount = false,
  state,
  skipAiState,
  everywhereState,
  importOnDevice,
  secondStepState,
  phone,
  onEverywhereRefused,
  onAuthenticatorRefused,
}: SettingsScreenProps & { onEverywhereRefused(): void; onAuthenticatorRefused(what: AccountChangedWhat): void }) {
  const { dispatch: tell } = useSave();
  const unfinished = useUnfinishedImport(owner);
  const [screen, act] = useReducer(tokenScreenReducer, state ?? initialTokenScreen(initial));
  const [second, actSecond] = useReducer(secondStepReducer, secondStepState ?? initialSecondStepScreen(secondStep));
  const timeZone = useTimeZone();
  const dialog = useRef<HTMLDialogElement>(null);
  const tryAgain = useRef<HTMLButtonElement>(null);
  const signInAgain = useRef<HTMLAnchorElement>(null);
  const handOver = useFocusHandOver(screen);

  // Next.js keeps a page the person has left, hidden, and can show it again
  // on Back, Forward or a link, with its state as it was. This runs as the
  // page is hidden (and as it unmounts): the sheet is given up, so a token on
  // it leaves the state and the page, and the native dialog, which keeps its
  // own open state, is closed. The browser's Back cannot be held up to ask
  // "Leave without copying?" first, so the token is dropped without asking.
  // While the token step is open the dialog is modal, so no link on the page
  // can be pressed; Back, Forward and the address bar are the only ways out.
  const hidden = useRef(false);
  const requests = useRef(0);
  useLayoutEffect(() => {
    hidden.current = false;
    const element = dialog.current;
    return () => {
      hidden.current = true;
      act({ type: "hidden" });
      element?.close();
    };
  }, []);

  const open = screen.sheet.step !== "closed";
  // The sheet is a native dialog: it keeps focus inside while open. Whether
  // it is open follows the state and nothing else. In a layout effect, as the
  // focus below is, which needs the dialog open or closed.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    else if (!open && element.open) element.close();
  }, [open]);

  // Focus goes where the design says after each step, once the dialog has
  // opened or closed, in the task that draws the step: what had focus went
  // with the step before, or with the sheet (USE-399).
  const focus = screen.focus;
  useLayoutEffect(() => {
    if (!focus) return;
    const ids: Record<typeof focus.target, string[]> = {
      label: ["token-label"],
      heading: ["token-sheet-heading"],
      copy: ["token-copy"],
      cancel: ["token-cancel"],
      create: ["token-create", "token-limit"],
      row: [`token-row-${focus.id}`],
      revoke: [`token-revoke-${focus.id}`],
    };
    for (const id of ids[focus.target]) {
      const element = document.getElementById(id);
      if (element) {
        element.focus();
        return;
      }
    }
  }, [focus]);

  // "Sign out everywhere" met another account's session: no device was signed out, and the notice says so.
  const accountChanged = useCallback(() => {
    onEverywhereRefused();
    tell({ type: "account_changed" });
  }, [onEverywhereRefused, tell]);

  // The same for the authenticator app: the notice says what was not done.
  const authenticatorAccountChanged = useCallback(
    (what: AccountChangedWhat) => {
      onAuthenticatorRefused(what);
      tell({ type: "account_changed" });
    },
    [onAuthenticatorRefused, tell],
  );

  /** A refusal that is not the section's own to show. */
  function changed(error: string): boolean {
    if (error !== "account_changed") return false;
    // Nothing from the reply is kept, and the whole screen goes.
    tell({ type: "account_changed" });
    return true;
  }

  async function create(label: string) {
    const problem = labelProblem(label);
    if (problem) return act({ type: "create_failed", error: problem });
    // Each request gets its own number, so its reply reaches only the sheet that sent it.
    requests.current += 1;
    const request = requests.current;
    act({ type: "create_start", request });
    const result = await callServer(() => createToken(owner, label), fetcher, owner);
    if (result.ok) {
      act({ type: "created", request, id: result.id, token: result.token, label: label.trim(), createdAt: new Date().toISOString() });
      return;
    }
    if (changed(result.error)) return;
    const errors: Record<string, CreateError> = { invalid_label: labelProblem(label) ?? "invalid", too_many_tokens: "too_many", signed_out: "signed_out", review_account: "review_account", session_busy: "session_busy" };
    act({ type: "create_failed", request, error: errors[result.error] ?? "failed" });
  }

  async function revoke(id: string) {
    act({ type: "revoke_start" });
    const result = await callServer(() => revokeToken(owner, id), fetcher, owner);
    if (result.ok) return act({ type: "revoked", id, at: new Date().toISOString() });
    if (changed(result.error)) return;
    if (result.error === "not_found") return act({ type: "revoke_gone", id });
    act({ type: "revoke_failed", error: result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed" });
  }

  /** To what the answer drew in place of "Try again" (USE-250); another failure leaves it there, with focus on it. */
  function focusTokens(tokens: TokenSummary[] | null) {
    if (tokens === null) return signInAgain.current?.focus();
    const first = document.getElementById(tokens.length > 0 ? `token-row-${orderTokens(tokens)[0].id}` : "tokens-none");
    if (first) first.focus();
    // The review account has no line for no tokens.
    else document.getElementById("tokens-heading")?.focus({ preventScroll: true });
  }

  async function reload() {
    if (screen.load.busy) return;
    act({ type: "reload_start" });
    const result = await callServer(() => listTokens(owner), fetcher, owner);
    handOver(tryAgain.current, () => focusTokens(result.ok ? result.tokens : null));
    if (result.ok) return act({ type: "reloaded", tokens: result.tokens });
    if (changed(result.error)) return;
    act({ type: "reload_failed", error: result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed" });
  }

  const limit = atLimit(screen.tokens);
  return (
    <>
      <PageHeading />
      <NewItems owner={owner} initial={skipAiByDefault} searchSendsQueries={searchSendsQueries} headingClassName={SECTION_HEADING} state={skipAiState} />
      <InstallSection />
      <ImportSection unfinished={unfinished} headingClassName={SECTION_HEADING} />
      <ExportSection headingClassName={SECTION_HEADING} />
      <LimitsSection owner={owner} initial={limits ?? null} budget={budget} dataBudget={dataBudget} serverNow={serverNow} headingClassName={SECTION_HEADING} />
      <section aria-labelledby="tokens-heading" className={SECTION}>
        <Intro />
        <div className="px-4 md:px-0">
          {reviewAccount ? (
            // The database refuses the review account a token (USE-110), so no sheet opens here.
            <ReviewAccountLine text={REVIEW_TOKENS_LINE} className="mt-4" />
          ) : limit ? (
            // Focus comes here when a sheet closes, in place of the button it replaced.
            <p id="token-limit" tabIndex={-1} data-fade-in className="mt-4 flex items-start gap-2 text-body-sm outline-none">
              <BesideLine>
                <InfoIcon />
              </BesideLine>
              <span>You have 10 active tokens, which is the most allowed. Revoke one you no longer use to create another.</span>
            </p>
          ) : (
            <Button id="token-create" variant="outlined" onClick={() => act({ type: "open_create" })} className="mt-4 flex items-center justify-center gap-2 md:w-auto! md:px-5">
              <PlusIcon size={20} />
              Create a token
            </Button>
          )}
        </div>
        <TokenList screen={screen} serverNow={serverNow} timeZone={timeZone} act={act} onReload={() => void reload()} tryAgainRef={tryAgain} signInAgainRef={signInAgain} reviewAccount={reviewAccount} />
      </section>

      <SecondStep
        owner={owner}
        screen={second}
        act={actSecond}
        signedInAt={signedInAt}
        activeTokens={activeTokenCount(screen.tokens)}
        importOnDevice={importOnDevice ?? unfinished !== null}
        timeZone={timeZone}
        headingClassName={SECTION_HEADING}
        onAccountChanged={authenticatorAccountChanged}
        onSeeTokens={showTokens}
        phone={phone}
        reviewAccount={reviewAccount}
        contactEmail={contactEmail}
      />

      <Account
        owner={owner}
        email={
          email ? (
            <p>
              Signed in as <bdi className="wrap-anywhere">{email}</bdi>
            </p>
          ) : (
            <p>Signed in</p>
          )
        }
        everywhere={
          <SignOutEverywhere
            owner={owner}
            activeTokens={activeTokenCount(screen.tokens)}
            importOnDevice={importOnDevice ?? unfinished !== null}
            authenticator={second.section.kind}
            onAccountChanged={accountChanged}
            onSeeTokens={showTokens}
            initial={everywhereState}
          />
        }
        reviewAccount={reviewAccount}
      />

      <PolicyFooter links={policyLinks} />

      {/* "Token revoked." is read out from here. It never holds a label or a token. */}
      <p role="status" className="sr-only">
        {screen.announcement}
      </p>

      <TokenSheet
        ref={dialog}
        sheet={screen.sheet}
        focus={screen.focus}
        tokens={screen.tokens}
        act={act}
        isHidden={() => hidden.current}
        onCreate={(label) => void create(label)}
        onRevoke={(id) => void revoke(id)}
      />
    </>
  );
}

type TokenListProps = {
  screen: TokenScreenState;
  serverNow: number;
  timeZone: string | undefined;
  act(action: TokenScreenAction): void;
  onReload(): void;
  /** For where focus goes when an answer takes "Try again" away (USE-250). */
  tryAgainRef: RefObject<HTMLButtonElement | null>;
  signInAgainRef: RefObject<HTMLAnchorElement | null>;
  /** The shared review account (USE-110): its line says tokens are off, so no empty text asks it to create one. */
  reviewAccount?: boolean;
};

function TokenList({ screen, serverNow, timeZone, act, onReload, tryAgainRef, signInAgainRef, reviewAccount = false }: TokenListProps) {
  const { tokens, load } = screen;
  if (tokens === null) {
    return (
      <div className="mt-6 px-4 md:px-0">
        <div role="alert">
          {load.error === "signed_out" ? (
            <SignedOutLine />
          ) : load.error === "session_busy" ? (
            <BusyLine>{BUSY_TOKENS_TEXT}</BusyLine>
          ) : (
            <ErrorLine>Couldn&apos;t load your tokens. Check your connection and try again.</ErrorLine>
          )}
        </div>
        {load.error === "signed_out" ? (
          <SignInAgain ref={signInAgainRef} />
        ) : (
          <Button ref={tryAgainRef} variant="outlined" onClick={onReload} aria-disabled={load.busy || undefined} className="mt-3 w-auto! aria-disabled:text-muted">
            Try again
          </Button>
        )}
      </div>
    );
  }
  if (tokens.length === 0) {
    if (reviewAccount) return null;
    return (
      <p id="tokens-none" tabIndex={-1} className="mt-4 px-4 text-body-sm text-muted outline-none md:px-0">
        No tokens yet. Create one for each device, so you can revoke one without affecting the others.
      </p>
    );
  }
  return (
    <ul className="mt-6 divide-y divide-border border-t border-border">
      {orderTokens(tokens).map((token) => (
        <TokenRow key={token.id} token={token} serverNow={serverNow} timeZone={timeZone} onRevoke={() => act({ type: "open_revoke", id: token.id })} />
      ))}
    </ul>
  );
}

/** "5 Dec 2026", always with the year. */
function day(time: string, timeZone: string | undefined): string {
  return savedAt(time, timeZone)?.date ?? "";
}

function LastUsed({ token, serverNow, timeZone }: { token: TokenSummary; serverNow: number; timeZone: string | undefined }) {
  // Worded from when the page was read, and does not tick.
  return token.lastUsedAt ? (
    <span>
      Last used <time dateTime={token.lastUsedAt}>{relativeTime(token.lastUsedAt, serverNow, timeZone)}</time>
    </span>
  ) : (
    <span>Never used</span>
  );
}

function TokenRow({ token, serverNow, timeZone, onRevoke }: { token: TokenSummary; serverNow: number; timeZone: string | undefined; onRevoke(): void }) {
  const revoked = token.revokedAt !== null;
  return (
    // Focus comes to the row itself after it is revoked: its "Revoke" is gone. To the first row also when "Try again" read the tokens (USE-250).
    <li id={`token-row-${token.id}`} tabIndex={-1} className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 outline-accent focus:outline-2 focus:-outline-offset-2 md:px-0 md:focus:outline-offset-2">
      {/* Narrower than about 320px, at a large text size, "Revoke" drops below the text. */}
      <div className="min-w-0 flex-1 basis-48">
        <p className={`line-clamp-2 text-body font-medium wrap-anywhere ${revoked ? "text-muted" : ""}`}>
          <bdi>{token.label}</bdi>
        </p>
        {/* As the item row's metadata line: each part carries its own separator, so no line starts or ends with one. */}
        <p className="mt-1 overflow-hidden text-meta text-muted">
          <span className="-ml-4 flex flex-wrap items-center">
            {revoked ? (
              <MetaPart icon={<BlockedIcon />}>
                <span>
                  Revoked <time dateTime={token.revokedAt ?? undefined}>{day(token.revokedAt ?? "", timeZone)}</time>
                </span>
              </MetaPart>
            ) : (
              <MetaPart>
                <span>
                  Created <time dateTime={token.createdAt}>{day(token.createdAt, timeZone)}</time>
                </span>
              </MetaPart>
            )}
            <MetaPart>
              <LastUsed token={token} serverNow={serverNow} timeZone={timeZone} />
            </MetaPart>
          </span>
        </p>
      </div>
      {/* The right side of a revoked row is kept for a later action, "delete what this token added". */}
      {revoked ? null : (
        <button id={`token-revoke-${token.id}`} type="button" onClick={onRevoke} className={ROW_BUTTON}>
          Revoke
          {/* The label is part of the name as text, never as an attribute. */}
          <span className="sr-only">
            {" "}
            <bdi>{token.label}</bdi>
          </span>
        </button>
      )}
    </li>
  );
}
