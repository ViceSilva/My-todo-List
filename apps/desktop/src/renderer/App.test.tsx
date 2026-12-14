// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bridge, CreateAccountInput, DesktopEvent, SessionInfo, SignInInput, SignInResult } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";
import { App } from "./App.tsx";

// The UI against a fake `window.todo` bridge.

function fakeBridge(opts: { session?: SessionInfo; signIn?: (i: SignInInput) => SignInResult } = {}) {
  let session: SessionInfo = opts.session ?? { signedIn: false };
  const listeners = new Set<(e: DesktopEvent) => void>();
  const bridge = {
    session: vi.fn(async () => session),
    signIn: vi.fn(async (input: SignInInput) => {
      const r = opts.signIn?.(input) ?? { ok: true };
      if (r.ok) session = { signedIn: true, serverUrl: "https://todo.example.com", email: input.email };
      return r;
    }),
    createAccount: vi.fn(async (input: CreateAccountInput) => {
      session = { signedIn: true, serverUrl: "https://todo.example.com", email: input.email };
      return { ok: true } as SignInResult;
    }),
    signOut: vi.fn(async () => {
      session = { signedIn: false };
    }),
    todosBetween: vi.fn(async () => []),
    backlog: vi.fn(async () => []),
    categories: vi.fn(async () => []),
    series: vi.fn(async () => []),
    listTokens: vi.fn(async () => ({ ok: true as const, value: [] })),
    loadSettings: vi.fn(async () => DEFAULT_SETTINGS),
    saveSettings: vi.fn(async () => {}),
    onEvent: (l: (e: DesktopEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as Partial<Bridge> as Bridge;
  const fire = (e: DesktopEvent) => {
    if (e.kind === "signed-out") session = { signedIn: false };
    for (const l of listeners) l(e);
  };
  return { bridge, fire };
}

function fillSignIn(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

afterEach(cleanup);

describe("App", () => {
  it("shows the sign-in screen when signed out and signs in with what was typed", async () => {
    const { bridge } = fakeBridge();
    render(<App api={bridge} />);

    await screen.findByRole("heading", { name: "Sign in" });
    fillSignIn("me@example.com", "secret");

    await screen.findByText("me@example.com");
    expect(bridge.signIn).toHaveBeenCalledWith({ email: "me@example.com", password: "secret" });
    expect(screen.queryByLabelText("Server URL")).toBeNull();
  });

  it("creates an account from the sign-in screen and lands in the app", async () => {
    const { bridge } = fakeBridge();
    render(<App api={bridge} />);
    await screen.findByRole("heading", { name: "Sign in" });
    fireEvent.click(screen.getByRole("button", { name: "New here? Create an account" }));
    await screen.findByRole("heading", { name: "Create account" });

    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a long enough password" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "different password!!" } });
    fireEvent.change(screen.getByLabelText("Sign-up code"), { target: { value: "the-code" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The passwords don't match.");
    expect(bridge.createAccount).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a long enough password" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "a long enough password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await screen.findByText("new@example.com");
    expect(bridge.createAccount).toHaveBeenCalledWith({ email: "new@example.com", password: "a long enough password", signupCode: "the-code" });
  });

  it("shows the error from a failed sign-in and stays on the form", async () => {
    const { bridge } = fakeBridge({ signIn: () => ({ ok: false, error: "Email or password is incorrect." }) });
    render(<App api={bridge} />);
    await screen.findByRole("heading", { name: "Sign in" });
    fillSignIn("me@example.com", "wrong");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Email or password is incorrect.");
    expect(screen.getByLabelText("Password")).toHaveProperty("value", "");
  });

  it("tells the user when the server refused a change, until dismissed", async () => {
    const { bridge, fire } = fakeBridge({ session: { signedIn: true, serverUrl: "https://todo.example.com", email: "me@example.com" } });
    render(<App api={bridge} />);
    await screen.findByText("me@example.com");

    await act(async () => fire({ kind: "sync-rejected", message: "The server couldn't save a change." }));
    expect((await screen.findByRole("alert")).textContent).toContain("The server couldn't save a change.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("skips the form when a session is stored, and returns to it when the session is revoked", async () => {
    const { bridge, fire } = fakeBridge({ session: { signedIn: true, serverUrl: "https://todo.example.com", email: "me@example.com" } });
    render(<App api={bridge} />);
    await screen.findByText("me@example.com");

    await act(async () => fire({ kind: "signed-out" }));
    await screen.findByRole("heading", { name: "Sign in" });
  });

  it("signs out from the app shell", async () => {
    const { bridge } = fakeBridge({ session: { signedIn: true, serverUrl: "https://todo.example.com", email: "me@example.com" } });
    render(<App api={bridge} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    await screen.findByRole("heading", { name: "Sign in" });
    expect(bridge.signOut).toHaveBeenCalled();
  });

  it("re-queries today's todos on a change event", async () => {
    const { bridge, fire } = fakeBridge({ session: { signedIn: true, serverUrl: "https://todo.example.com", email: "me@example.com" } });
    render(<App api={bridge} />);
    await screen.findByText("me@example.com");
    await vi.waitFor(() => expect(bridge.todosBetween).toHaveBeenCalledTimes(1));

    await act(async () => fire({ kind: "changed", source: "pull" }));
    await vi.waitFor(() => expect(bridge.todosBetween).toHaveBeenCalledTimes(2));
  });

  it("opens the MCP tokens dialog from the top bar", async () => {
    const { bridge } = fakeBridge({ session: { signedIn: true, serverUrl: "https://todo.example.com", email: "me@example.com" } });
    render(<App api={bridge} />);

    fireEvent.click(await screen.findByRole("button", { name: "MCP tokens" }));
    await screen.findByRole("dialog", { name: "MCP tokens" });
    expect(bridge.listTokens).toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "MCP tokens" })).toBeNull();
  });
});
