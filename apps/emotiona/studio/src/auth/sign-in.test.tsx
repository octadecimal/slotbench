import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  STUDIO_PREFERENCES_STORAGE_KEY,
  resetMotionSyncForTests,
  resetPreferences,
} from "../preferences";
import {
  DEFAULT_SIGN_IN_CYCLE_MS,
  SIGN_IN_CAROUSEL_SLIDES,
} from "../showcase/sign-in-carousel";
import { stubLocation } from "./location-stub";
import { SignIn } from "./sign-in";

const me = { username: "tester", role: "member" };
const unauthenticated = () =>
  Response.json(
    { error: { code: "unauthenticated", message: "Sign in.", path: null } },
    { status: 401 },
  );
const badLogin = () =>
  Response.json(
    { error: { code: "invalid_credentials", message: "x", path: null } },
    { status: 401 },
  );

function stubApi(handler: (path: string) => Response | Promise<Response>) {
  const fetch = vi.fn(async (path: string) => handler(path));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function fillAndSubmit(
  user: ReturnType<typeof userEvent.setup>,
  password = "test",
) {
  await user.type(await screen.findByLabelText("Username"), "tester");
  await user.type(screen.getByLabelText("Password"), `${password}{Enter}`);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  resetPreferences();
  resetMotionSyncForTests();
  delete document.documentElement.dataset.motionPreference;
  delete document.documentElement.dataset.reducedMotion;
});

describe("sign-in page", () => {
  it("syncs the stored reduced-motion preference onto the root element", async () => {
    localStorage.setItem(
      STUDIO_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        sound: {
          enabled: true,
          volume: 0.7,
          categories: { playtest: true, generation: true, optimization: false },
        },
        motion: "reduced",
        layoutWidth: "wide",
        display: {
          unitMode: "multiplier",
          currency: "USD",
          baseStake: 1,
          precision: "standard",
        },
      }),
    );
    resetMotionSyncForTests();
    stubLocation("/sign-in");
    stubApi(() => unauthenticated());
    render(<SignIn />);
    await screen.findByRole("heading", { name: "Sign in to Emotiona" });
    expect(document.documentElement.dataset.motionPreference).toBe("reduced");
    expect(document.documentElement.dataset.reducedMotion).toBe("true");
  });

  it("shows the form, lead and focused heading when signed out", async () => {
    stubLocation("/sign-in");
    stubApi(() => unauthenticated());
    render(<SignIn />);
    const heading = await screen.findByRole("heading", {
      name: "Sign in to Emotiona",
    });
    expect(heading).toHaveFocus();
    expect(
      screen.getByText("Open your games or design a new one."),
    ).toBeVisible();
    const verifyLink = screen.getByRole("link", {
      name: "Verify an archive offline",
    });
    expect(verifyLink).toBeVisible();
    expect(verifyLink).toHaveAttribute("href", "/verify");
    expect(screen.getByRole("banner")).toContainElement(verifyLink);
    expect(screen.getByText("© 2026 Dylan Heyes")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("leaves for next when a session already exists", async () => {
    const { replace } = stubLocation("/sign-in?next=%2Fworkspace%3Fa%3D1");
    stubApi(() => Response.json(me));
    render(<SignIn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace?a=1"));
  });

  it("uses the served path as next when the page is served in place", async () => {
    const { replace } = stubLocation("/workspace?b=2");
    stubApi(() => Response.json(me));
    render(<SignIn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace?b=2"));
  });

  it("ignores unsafe next values", async () => {
    const { replace } = stubLocation("/sign-in?next=%2F%2Fevil.example");
    stubApi(() => Response.json(me));
    render(<SignIn />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it.each([
    ["expired=1", "Your session ended. Sign in again to continue."],
    ["signed-out=1", "You signed out."],
  ])("shows the notice for ?%s and focuses Username", async (query, text) => {
    stubLocation(`/sign-in?${query}`);
    stubApi(() => unauthenticated());
    render(<SignIn />);
    expect(await screen.findByRole("status")).toHaveTextContent(text);
    expect(screen.getByLabelText("Username")).toHaveFocus();
  });

  it("navigates only after /api/auth/me confirms the session", async () => {
    const { replace } = stubLocation("/sign-in?next=%2Fx");
    const user = userEvent.setup();
    let signedIn = false;
    stubApi((path) => {
      if (path === "/api/auth/login") {
        signedIn = true;
        return Response.json(me);
      }
      return signedIn ? Response.json(me) : unauthenticated();
    });
    render(<SignIn />);
    await fillAndSubmit(user);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/x"));
  });

  it("holds and explains cookies when login succeeds but /api/auth/me stays 401", async () => {
    const { replace } = stubLocation("/sign-in");
    const user = userEvent.setup();
    stubApi((path) =>
      path === "/api/auth/login" ? Response.json(me) : unauthenticated(),
    );
    render(<SignIn />);
    await fillAndSubmit(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This browser did not keep the sign-in. Allow cookies for this site and try again.",
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows an alert and focuses Password after a wrong password", async () => {
    stubLocation("/sign-in");
    const user = userEvent.setup();
    stubApi((path) =>
      path === "/api/auth/login" ? badLogin() : unauthenticated(),
    );
    render(<SignIn />);
    await fillAndSubmit(user, "nope");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The username or password is incorrect.",
    );
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(
      "The username or password is incorrect.",
    );
  });

  it.each([
    ["900", "Try again in 15 minutes."],
    ["30", "Try again in 1 minute."],
  ])("reports the wait for Retry-After %s", async (seconds, text) => {
    stubLocation("/sign-in");
    const user = userEvent.setup();
    stubApi((path) =>
      path === "/api/auth/login"
        ? new Response("{}", {
            status: 429,
            headers: { "Retry-After": seconds },
          })
        : unauthenticated(),
    );
    render(<SignIn />);
    await fillAndSubmit(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Too many sign-in attempts. ${text}`,
    );
  });

  it("shows a connection error when the check cannot reach the service", async () => {
    stubLocation("/sign-in");
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    render(<SignIn />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Emotiona could not be reached. Check the connection and reload.",
    );
  });

  it("renders the sign-in carousel without Start tour here and auto-cycles while heading or Username is focused", () => {
    vi.useFakeTimers();
    stubLocation("/sign-in");
    stubApi(() => unauthenticated());

    const { container } = render(<SignIn />);
    expect(container.querySelector(".sign-in-carousel")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: /Start tour here/i }),
    ).toBeNull();

    const heading = screen.getByRole("heading", {
      name: "Sign in to Emotiona",
    });
    expect(heading).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    act(() => {
      screen.getByLabelText("Username").focus();
    });
    expect(screen.getByLabelText("Username")).toHaveFocus();

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[1]!.title,
    );
  });

  it("does not write a showcase handoff on login", async () => {
    const rootNav = stubLocation("/sign-in");
    const user = userEvent.setup();
    let signedIn = false;
    stubApi((path) => {
      if (path === "/api/auth/login") {
        signedIn = true;
        return Response.json(me);
      }
      return signedIn ? Response.json(me) : unauthenticated();
    });
    render(<SignIn />);
    fireEvent.click(screen.getByRole("tab", { name: /Generate/i }));
    fireEvent.click(screen.getByRole("button", { name: "Pause carousel" }));
    await fillAndSubmit(user);
    await waitFor(() => expect(rootNav.replace).toHaveBeenCalledWith("/"));
    expect(sessionStorage.length).toBe(0);
  });
});
