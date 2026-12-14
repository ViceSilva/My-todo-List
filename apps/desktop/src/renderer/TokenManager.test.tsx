// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays, today } from "@todo/core";
import type { Bridge, McpToken, TokenResult } from "../shared/api.ts";
import { ApiContext } from "./hooks.ts";
import { TokenManager } from "./TokenManager.tsx";

// The token dialog against a fake bridge that keeps tokens in memory.

const iso = (d: string) => `${d}T12:00:00Z`;
const row = (over: Partial<McpToken>): McpToken => ({
  id: "t1",
  name: "Laptop",
  created_at: iso("2026-12-01"),
  last_used_at: iso("2026-12-01"),
  expires_on: addDays(today(new Date()), 30),
  expired: false,
  ...over,
});

function setup(initial: McpToken[] = [], overrides: Partial<Bridge> = {}) {
  let tokens = [...initial];
  const ok = <T,>(value: T): TokenResult<T> => ({ ok: true, value });
  const bridge = {
    listTokens: vi.fn(async () => ok([...tokens])),
    createToken: vi.fn(async ({ name, expiresOn }: { name: string; expiresOn: string }) => {
      const t = row({ id: `t${tokens.length + 1}`, name, expires_on: expiresOn });
      tokens = [t, ...tokens];
      return ok({ ...t, token: "s3cret-value" });
    }),
    setTokenExpiry: vi.fn(async (id: string, expiresOn: string) => {
      tokens = tokens.map((t) => (t.id === id ? { ...t, expires_on: expiresOn, expired: false } : t));
      return ok(tokens.find((t) => t.id === id)!);
    }),
    deleteToken: vi.fn(async (id: string) => {
      tokens = tokens.filter((t) => t.id !== id);
      return ok(null);
    }),
    ...overrides,
  } as Partial<Bridge> as Bridge;
  const onClose = vi.fn();
  render(
    <ApiContext.Provider value={bridge}>
      <TokenManager serverUrl="https://todo.example.com" onClose={onClose} />
    </ApiContext.Provider>,
  );
  return { bridge, onClose };
}

afterEach(cleanup);

describe("TokenManager", () => {
  it("lists existing tokens with their expiry and when they were last used", async () => {
    setup([row({ name: "Laptop" }), row({ id: "t2", name: "Desktop", last_used_at: iso("2026-12-10") })]);

    await screen.findByText("Laptop");
    expect(screen.getByText("Desktop")).toBeTruthy();
    expect(screen.getByText(/never used/)).toBeTruthy();
    expect(screen.getByText(/last used/)).toBeTruthy();
    expect((screen.getByLabelText("Expiry of Laptop") as HTMLInputElement).value).toBe(addDays(today(new Date()), 30));
  });

  it("says when there are no tokens", async () => {
    setup();
    await screen.findByText("No tokens yet.");
  });

  it("creates a token and shows its secret once", async () => {
    const { bridge } = setup();
    await screen.findByText("No tokens yet.");

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Claude Code" } });
    fireEvent.change(screen.getByLabelText("Expires on"), { target: { value: addDays(today(new Date()), 10) } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    const secret = await screen.findByLabelText("Token secret");
    expect(secret.textContent).toBe("s3cret-value");
    expect(bridge.createToken).toHaveBeenCalledWith({ name: "Claude Code", expiresOn: addDays(today(new Date()), 10) });
    await screen.findByText("Claude Code");

    fireEvent.click(screen.getByRole("button", { name: "I saved it" }));
    expect(screen.queryByLabelText("Token secret")).toBeNull();
    expect(screen.queryByText("s3cret-value")).toBeNull();
  });

  it("copies a ready-to-run Claude Code command with the server and the token", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    await screen.findByText("No tokens yet.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy Claude Code command" }));

    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const command = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(command).toContain("TODO_SERVER_URL=https://todo.example.com");
    expect(command).toContain("TODO_TOKEN=s3cret-value");
  });

  it("won't create a token without a name or with a date outside the allowed range", async () => {
    setup();
    await screen.findByText("No tokens yet.");
    const create = screen.getByRole("button", { name: "Create token" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    expect(create.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Expires on"), { target: { value: addDays(today(new Date()), -1) } });
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Expires on"), { target: { value: addDays(today(new Date()), 366) } });
    expect(create.disabled).toBe(true);
  });

  it("changes a token's expiry only after Save", async () => {
    const { bridge } = setup([row({})]);
    const input = (await screen.findByLabelText("Expiry of Laptop")) as HTMLInputElement;
    const save = screen.getByRole("button", { name: "Save expiry of Laptop" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    const next = addDays(today(new Date()), 60);
    fireEvent.change(input, { target: { value: next } });
    expect(bridge.setTokenExpiry).not.toHaveBeenCalled();
    fireEvent.click(save);

    await waitFor(() => expect(bridge.setTokenExpiry).toHaveBeenCalledWith("t1", next));
    await waitFor(() => expect((screen.getByLabelText("Expiry of Laptop") as HTMLInputElement).value).toBe(next));
  });

  it("flags an expired token so its date can be moved", async () => {
    setup([row({ expired: true, expires_on: addDays(today(new Date()), -3) })]);
    await screen.findByText(/Expired/);
  });

  it("deletes a token only after confirming", async () => {
    const { bridge } = setup([row({})]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete Laptop" }));
    expect(bridge.deleteToken).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByRole("button", { name: "Delete Laptop" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete Laptop" }));
    await waitFor(() => expect(bridge.deleteToken).toHaveBeenCalledWith("t1"));
    await screen.findByText("No tokens yet.");
  });

  it("shows the server's error when a change fails", async () => {
    setup([], { createToken: vi.fn(async () => ({ ok: false as const, error: "Can't reach the server." })) });
    await screen.findByText("No tokens yet.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Can't reach the server.");
    expect(screen.queryByLabelText("Token secret")).toBeNull();
  });

  it("closes with Escape and with Done", async () => {
    const { onClose } = setup();
    await screen.findByText("No tokens yet.");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
