/** The slice of electron-updater's `autoUpdater` we use (it reads the feed from app-update.yml, i.e. build.publish). */
export interface Updater {
  checkForUpdatesAndNotify(): Promise<unknown>;
}

/**
 * Installed app: check GitHub Releases once at startup; electron-updater downloads in the
 * background and installs on quit. Dev (`electron-vite dev`) has no release feed, so skip.
 */
export function startAutoUpdate(opts: { isPackaged: boolean; updater: Updater; onError?: (e: unknown) => void }): void {
  if (!opts.isPackaged) return;
  opts.updater.checkForUpdatesAndNotify().catch((e: unknown) => opts.onError?.(e));
}
