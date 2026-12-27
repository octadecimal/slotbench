import { Status } from "@slotbench/ui/status";
import { Field } from "@slotbench/ui/field";
import { panelClassName } from "@slotbench/ui/panel";
import { Button, buttonClassName } from "@slotbench/ui/button";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Brand } from "../brand";
import "../preferences/preferences.css";
import { useSyncMotionAttribute } from "../preferences/motion";
import { Landscape } from "../showcase/landscape";
import { SignInCarousel } from "../showcase/sign-in-carousel";
import { fetchAccount, safeNext, signIn } from "./client";

type Notice = "expired" | "signed-out";
type Problem = "invalid" | "limited" | "failed" | "unreachable" | "cookies";

const SIGN_IN_PATH = "/sign-in";

const notices: Record<Notice, string> = {
  expired: "Your session ended. Sign in again to continue.",
  "signed-out": "You signed out.",
};

function minutes(seconds: number): string {
  const count = Math.max(1, Math.ceil(seconds / 60));
  return `${count} ${count === 1 ? "minute" : "minutes"}`;
}

// A page the service served in place of Studio keeps its own address as the
// destination; the sign-in address itself carries it in ?next.
function destination(): string {
  const { pathname, search } = window.location;
  return pathname === SIGN_IN_PATH
    ? safeNext(new URLSearchParams(search).get("next"))
    : pathname + search;
}

function noticeFromLocation(): Notice | undefined {
  const params = new URLSearchParams(window.location.search);
  if (params.get("expired") === "1") return "expired";
  if (params.get("signed-out") === "1") return "signed-out";
  return undefined;
}

export function SignIn() {
  // Standalone /sign-in has no AuthGate above it, so it syncs the motion
  // attribute itself.
  useSyncMotionAttribute();
  const heading = useRef<HTMLHeadingElement>(null);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [notice] = useState(noticeFromLocation);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [retryAfter, setRetryAfter] = useState(60);

  useEffect(() => {
    (notice ? username.current : heading.current)?.focus();
  }, [notice]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAccount(controller.signal).then(
      (account) => {
        if (!controller.signal.aborted && account) {
          window.location.replace(destination());
        }
      },
      () => {
        if (!controller.signal.aborted) setProblem("unreachable");
      },
    );
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const name = username.current?.value ?? "";
    const secret = password.current?.value ?? "";
    setSubmitting(true);
    setProblem(null);
    const result = await signIn(name, secret);
    if (result.kind === "signed-in") {
      // Navigate only when the browser really keeps the session cookie.
      const confirmed = await fetchAccount().catch(() => null);
      if (confirmed) {
        window.location.replace(destination());
        return;
      }
      setSubmitting(false);
      setProblem("cookies");
      return;
    }
    setSubmitting(false);
    if (result.kind === "limited") setRetryAfter(result.retryAfterSeconds);
    setProblem(result.kind);
    if (result.kind === "invalid") {
      password.current?.focus();
      password.current?.select();
    }
  }

  const message =
    problem === "invalid"
      ? "The username or password is incorrect."
      : problem === "limited"
        ? `Too many sign-in attempts. Try again in ${minutes(retryAfter)}.`
        : problem === "failed"
          ? "Sign-in failed. Check the connection and try again."
          : problem === "unreachable"
            ? "Emotiona could not be reached. Check the connection and reload."
            : problem === "cookies"
              ? "This browser did not keep the sign-in. Allow cookies for this site and try again."
              : null;

  return (
    <div className="sign-in-page">
      <header className="sign-in-top sign-in-top-aligned">
        <Brand />
        <a
          className={buttonClassName({
            className: "sign-in-verify-link",
          })}
          href="/verify"
        >
          <span>Verify an archive offline</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </a>
      </header>
      <main className="sign-in-main">
        <div className="sign-in-landscape" aria-hidden="true">
          <Landscape />
        </div>
        <div className="sign-in-layout">
          <div className={panelClassName({ className: "sign-in-panel" })}>
            <div className="sign-in-header">
              <h1 ref={heading} tabIndex={-1} className="sign-in-heading">
                <span className="ui-label sign-in-heading-lead">
                  Sign in to
                </span>{" "}
                <span className="ui-display sign-in-heading-brand">
                  Emotiona
                </span>
              </h1>
              <p className="sign-in-lead">
                Open your games or design a new one.
              </p>
            </div>
            {notice && (
              <p
                className={`sign-in-notice sign-in-notice-${notice}`}
                role="status"
              >
                <Status
                  status={notice === "expired" ? "attention" : "passed"}
                />
                <span>{notices[notice]}</span>
              </p>
            )}
            <form className="sign-in-form" onSubmit={(e) => void submit(e)}>
              <div className="sign-in-field">
                <label
                  htmlFor="sign-in-username"
                  className="sign-in-field-label"
                >
                  Username
                </label>
                <Field
                  ref={username}
                  id="sign-in-username"
                  className="sign-in-input"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </div>
              <div className="sign-in-field">
                <label
                  htmlFor="sign-in-password"
                  className="sign-in-field-label"
                >
                  Password
                </label>
                <Field
                  ref={password}
                  id="sign-in-password"
                  className="sign-in-input"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  aria-invalid={problem === "invalid"}
                  aria-describedby={message ? errorId : undefined}
                />
              </div>
              {message && (
                <p id={errorId} className="sign-in-error" role="alert">
                  <Status status="failed" />
                  <span>{message}</span>
                </p>
              )}
              <Button
                variant="primary"
                className="sign-in-submit"
                type="submit"
                disabled={submitting}
              >
                {submitting ? "Signing in…" : "Sign in"}
              </Button>
            </form>
          </div>
          <SignInCarousel />
        </div>
        <footer className="ui-label sign-in-footer">© 2026 Dylan Heyes</footer>
      </main>
    </div>
  );
}
