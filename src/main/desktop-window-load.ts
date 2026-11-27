interface LoadingContents {
  isDestroyed(): boolean
  isLoading(): boolean
  stop(): void
  getURL?: () => string
  once(event: 'did-stop-loading' | 'destroyed', listener: () => void): unknown
  removeListener(event: 'did-stop-loading' | 'destroyed', listener: () => void): unknown
}
interface LoadingWindow {
  isDestroyed(): boolean
  webContents: LoadingContents
  loadURL(url: string): Promise<void>
}

const IDLE_DRAIN_MS = 50

function currentUrl(contents: LoadingContents): string {
  try {
    return contents.getURL?.() ?? ''
  } catch {
    return ''
  }
}

function sameDocument(current: string, requested: string): boolean {
  if (current === requested) return true
  if (current.length === 0 || requested.length === 0) return false
  try {
    return new URL(current).href === new URL(requested).href
  } catch {
    return false
  }
}

/** Idle file:// → dsh-app:// transitions need a short settle; same-scheme reloads do not. */
function needsIdleDrain(current: string, requested: string): boolean {
  if (sameDocument(current, requested) || current.length === 0) return false
  try {
    return new URL(current).protocol !== new URL(requested).protocol
  } catch {
    return current !== requested
  }
}

/** Electron sometimes rejects a new loadURL with ERR_FAILED that still names the previous document. */
export function isMisattributedNavigationFailure(error: unknown, requestedUrl: string): boolean {
  if (typeof error !== 'object' || error === null) return false
  const navigationError = error as { code?: unknown; errno?: unknown; message?: unknown }
  const failed = navigationError.code === 'ERR_FAILED' || navigationError.code === -2 || navigationError.errno === -2
  if (!failed || typeof navigationError.message !== 'string') return false
  const match = navigationError.message.match(/loading ['"]([^'"]+)['"]/)
  return Boolean(match?.[1] && match[1] !== requestedUrl)
}

async function drainNavigation(
  contents: LoadingContents,
  inactive: () => boolean,
  timeoutMs: number,
  mode: 'hard' | 'soft'
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let finished = false
    const cleanup = () => {
      clearTimeout(timer)
      contents.removeListener('did-stop-loading', stopped)
      contents.removeListener('destroyed', stopped)
    }
    const stopped = () => {
      if (finished) return
      finished = true
      cleanup()
      resolve()
    }
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      cleanup()
      if (mode === 'soft' || inactive()) resolve()
      else reject(Object.assign(new Error('Timed out draining the previous desktop navigation.'), { code: 'ERR_FAILED' }))
    }, timeoutMs)
    contents.once('did-stop-loading', stopped)
    contents.once('destroyed', stopped)
    try {
      contents.stop()
    } catch (error) {
      finished = true
      cleanup()
      if (mode === 'soft') resolve()
      else reject(error)
    }
  })
}

/** Electron's loadURL promise also observes failures from an older stopped load.
 * Drain that load before registering the replacement promise, rather than treating
 * a late ERR_ABORTED as successful recovery or retrying arbitrary cancellations.
 *
 * After splash sits idle during Host startup, Windows can also reject the first
 * `dsh-app://` load with ERR_FAILED that still names the previous file:// document.
 * Soft-drain before a URL change and retry that misattribution once locally.
 */
export async function loadDesktopWindowAfterStop(
  window: LoadingWindow,
  url: string,
  cancelled: () => boolean,
  drainTimeoutMs = 5_000
): Promise<void> {
  const contents = window.webContents
  const inactive = () => cancelled() || window.isDestroyed() || contents.isDestroyed()
  if (inactive()) return
  if (contents.isLoading()) {
    await drainNavigation(contents, inactive, drainTimeoutMs, 'hard')
  } else if (needsIdleDrain(currentUrl(contents), url)) {
    await drainNavigation(contents, inactive, IDLE_DRAIN_MS, 'soft')
  }
  // A controller timeout or superseding navigation may finish while draining.
  if (inactive()) return
  try {
    await window.loadURL(url)
  } catch (error) {
    if (inactive()) return
    if (!isMisattributedNavigationFailure(error, url)) throw error
    if (sameDocument(currentUrl(contents), url)) return
    await drainNavigation(contents, inactive, IDLE_DRAIN_MS, 'soft')
    if (inactive()) return
    await window.loadURL(url)
  }
}
