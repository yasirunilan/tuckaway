"use client";

import { useEffect } from "react";

import { watchAnswers } from "@/lib/auth/busy-spell";

/**
 * Lets the thumbnails see a busy spell end (USE-226): each answer the page
 * gets through `fetch`, from the app's own helpers, the router or a server
 * action, is looked at for X-Tuckaway-Busy alone and handed on unchanged.
 * Draws nothing.
 */
export function AnswerWatch() {
  useEffect(() => {
    watchAnswers(window);
  }, []);
  return null;
}
