"use server";

import { headers } from "next/headers";

import { makeSignUpAccount } from "./sign-up";
import { isHumanRequest } from "./bot-check";
import { askSignUpState, runSignUp } from "./sign-up-flow";
import { readSignUpSettings } from "./sign-up-settings";
import type { SignUpReply } from "./sign-up-state";

// The create-account step's one server function (USE-106). Every function
// exported from a "use server" file can be called by a direct POST, so this
// file exports this one and nothing else (sign-up-actions.test.ts), and it
// checks its caller itself (sign-up-flow.ts).

export async function startSignUp(_previous: SignUpReply | null, formData: FormData): Promise<SignUpReply> {
  return runSignUp(formData, {
    headers,
    settings: readSignUpSettings,
    botCheck: isHumanRequest,
    signUpState: askSignUpState,
    makeAccount: makeSignUpAccount,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.error(line),
  });
}
