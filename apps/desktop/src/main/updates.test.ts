import { describe, expect, it, vi } from "vitest";
import { startAutoUpdate } from "./updates.ts";

describe("auto-update (docs/architecture.md > Deployment)", () => {
  it("checks GitHub Releases when running as the installed app", () => {
    const updater = { checkForUpdatesAndNotify: vi.fn(async () => null) };
    startAutoUpdate({ isPackaged: true, updater });
    expect(updater.checkForUpdatesAndNotify).toHaveBeenCalledOnce();
  });

  it("never runs in development", () => {
    const updater = { checkForUpdatesAndNotify: vi.fn(async () => null) };
    startAutoUpdate({ isPackaged: false, updater });
    expect(updater.checkForUpdatesAndNotify).not.toHaveBeenCalled();
  });

  it("reports a failed check instead of crashing the app (offline, no release yet)", async () => {
    const failure = new Error("net::ERR_INTERNET_DISCONNECTED");
    const onError = vi.fn();
    startAutoUpdate({ isPackaged: true, updater: { checkForUpdatesAndNotify: () => Promise.reject(failure) }, onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
  });
});
