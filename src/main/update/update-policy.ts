export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000
export const UPDATE_STARTUP_DELAY_MS = 15_000
export const UPDATE_STARTUP_JITTER_MS = 15_000
export const AUTO_INSTALL_ON_APP_QUIT = false

/** Packaged macOS and Windows can ask the gateway whether a release exists. */
export function supportsUpdateCheck(isPackaged: boolean, platform: NodeJS.Platform): boolean {
  return isPackaged && (platform === 'darwin' || platform === 'win32')
}

/**
 * Only packaged Windows installs in-app. Unsigned macOS builds open the
 * installer download instead of replacing the app from electron-updater.
 */
export function supportsInAppInstall(isPackaged: boolean, platform: NodeJS.Platform): boolean {
  return isPackaged && platform === 'win32'
}

export function supportsAutoUpdates(isPackaged: boolean, platform: NodeJS.Platform): boolean {
  return supportsUpdateCheck(isPackaged, platform)
}

export function shouldCheckAfterResume(lastCheckedAt: number, now = Date.now()): boolean {
  return now - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS
}
