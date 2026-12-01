/**
 * Deciding a download region by asking the network.
 *
 * The alternative was reading the system time zone, and it is wrong for
 * exactly the people who most need this to work: someone in Shanghai behind
 * a corporate proxy or a VPN reaches the official registry perfectly well
 * and would be routed onto mirrors they do not need, while a Chinese-locale
 * machine sitting in Singapore would be routed onto mirrors that are further
 * away than the origin. A time zone says where a clock is. It does not say
 * what the network can reach, which is the only question here.
 *
 * The probe measures the thing itself. npm registries race for the same
 * small document. A second race asks whether a China GitHub prefix answers
 * a small raw file before GitHub itself. China wins when its npm registry
 * answers first, or when a prefix answers before the direct request —
 * that is the case where the mainland route, GitHub acceleration included,
 * is the faster one. Anything else, including a network that answers
 * nothing, stays global. There is no latency threshold to tune.
 *
 * A pinned region is not measured again. Automatic mode is: every start
 * probes and may replace the region it saved last time. Re-probing a pin
 * would make "I chose global" fail the next morning.
 */

import { logEvent } from './log.ts'
import { marketFetch } from './net.ts'
import {
  CHINA_GITHUB_PROXIES, githubRoutesFor, rememberGithubRoute, routesFor, throughProxy,
  type GithubRoute, type GithubService, type Region,
} from './regions.ts'

/**
 * What to ask each registry for.
 *
 * The market's own package: present on every npm mirror worth using, and
 * small — the `latest` document is a few KB, against ~320KB for the full
 * packument. A probe that downloads a third of a megabyte to answer "which
 * of these is closer" has spent more than the answer is worth.
 */
const PROBE_PATH = 'dshmarket/latest'

/**
 * One small raw file, raced direct against the China prefixes.
 *
 * Raw is the service those prefixes are known to serve. The region decision
 * needs a single comparable request, not a per-service winner — that race
 * happens later, and only after China is the region in force.
 */
const GITHUB_REGION_PROBE_URL = 'https://raw.githubusercontent.com/dsh-market/dsh-market/HEAD/LICENSE'

/** A small document per GitHub service, used to pick the fastest China route. */
const SERVICE_PROBE_URL: Record<GithubService, string> = {
  git: 'https://github.com/dsh-market/dsh-market/info/refs?service=git-upload-pack',
  raw: GITHUB_REGION_PROBE_URL,
  avatar: 'https://avatars.githubusercontent.com/u/9919?s=40',
}

/** One observation the decision function can see, in completion order. */
export type ProbeCompletion =
  | { kind: 'npm'; region: Region }
  | { kind: 'github'; route: 'direct' | 'proxy' }

/**
 * One racer. `run` resolves only after a useful body arrived; a rejection
 * is a miss and is left out of the completion list.
 */
export interface ProbeTask {
  completion: ProbeCompletion
  run: (signal: AbortSignal) => Promise<void>
}

/**
 * Pick a region from completions in the order they finished.
 *
 * China npm first beats every later signal. Otherwise a GitHub prefix that
 * finished before the direct request selects China — the acceleration is
 * part of that region, not a separate switch. No timezone input: the same
 * list decides the same region everywhere.
 */
export function decideRegion(completions: readonly ProbeCompletion[]): Region {
  const firstNpm = completions.find(item => item.kind === 'npm')
  if (firstNpm?.kind === 'npm' && firstNpm.region === 'china') return 'china'
  const firstGithub = completions.find(item => item.kind === 'github')
  if (firstGithub?.kind === 'github' && firstGithub.route === 'proxy') return 'china'
  return 'global'
}

/**
 * Race the tasks and apply {@link decideRegion}, stopping once the outcome
 * can no longer change.
 *
 * @param timeoutMs - how long to wait before giving up on whatever is left.
 * @returns the winning region, or `global` when nothing answered — an
 *   unreachable network is not evidence for switching routes.
 */
export async function probeFromTasks(tasks: readonly ProbeTask[], timeoutMs = 2500): Promise<Region> {
  if (tasks.length === 0) return 'global'
  const controller = new AbortController()
  const completions: ProbeCompletion[] = []
  let npmFinished = 0
  let npmTotal = 0
  let proxyFinished = 0
  let proxyTotal = 0
  for (const task of tasks) {
    if (task.completion.kind === 'npm') npmTotal += 1
    else if (task.completion.route === 'proxy') proxyTotal += 1
  }
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (region: Region): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      controller.abort()
      resolve(region)
    }
    timer = setTimeout(() => { finish(decideRegion(completions)) }, timeoutMs)
    const consider = (): void => {
      if (decideRegion(completions) === 'china') {
        finish('china')
        return
      }
      const npmOpen = !completions.some(item => item.kind === 'npm') && npmFinished < npmTotal
      const proxyOpen = !completions.some(item => item.kind === 'github' && item.route === 'direct')
        && proxyFinished < proxyTotal
      if (!npmOpen && !proxyOpen) finish('global')
    }
    for (const task of tasks) {
      void (async () => {
        try {
          await task.run(controller.signal)
          completions.push(task.completion)
        } catch { /* a miss, or the abort that follows a decision */ }
        if (task.completion.kind === 'npm') npmFinished += 1
        else if (task.completion.route === 'proxy') proxyFinished += 1
        if (!settled) consider()
      })()
    }
  })
}

/** Ask one registry for the probe document. Resolves only after the body. */
function npmTask(region: Region, registry: string): ProbeTask {
  return {
    completion: { kind: 'npm', region },
    run: async signal => {
      const res = await marketFetch(`${registry}/${PROBE_PATH}`, {
        signal,
        headers: { accept: 'application/json', 'user-agent': 'dsh-market' },
      })
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
      await res.arrayBuffer()
    },
  }
}

/** Ask GitHub, or a prefix in front of it, for one URL. */
function githubTask(route: 'direct' | 'proxy', proxy: string | null, url: string): ProbeTask {
  return {
    completion: { kind: 'github', route },
    run: async signal => {
      const res = await marketFetch(throughProxy(proxy, url), {
        signal,
        headers: { 'user-agent': 'dsh-market' },
      })
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
      await res.arrayBuffer()
    },
  }
}

/**
 * Ask the registries and the GitHub routes the same questions; decide from
 * whichever answers first.
 *
 * @param timeoutMs - how long to wait before giving up on all of them.
 * @param env - environment, for the registry overrides.
 */
export async function probeRegion(timeoutMs = 2500, env: NodeJS.ProcessEnv = process.env): Promise<Region> {
  const tasks: ProbeTask[] = []
  const globalRegistry = routesFor('global', env).npmRegistry
  const chinaRegistry = routesFor('china', env).npmRegistry
  // One mirror named for both regions cannot vote. An override that points
  // them at the same host would otherwise crown whoever's request was
  // scheduled first.
  if (globalRegistry !== chinaRegistry) {
    tasks.push(npmTask('global', globalRegistry), npmTask('china', chinaRegistry))
  }
  tasks.push(githubTask('direct', null, GITHUB_REGION_PROBE_URL))
  for (const proxy of CHINA_GITHUB_PROXIES) tasks.push(githubTask('proxy', proxy, GITHUB_REGION_PROBE_URL))
  return probeFromTasks(tasks, timeoutMs)
}

/**
 * The region to run under.
 *
 * A stored region is kept when automatic mode is off. Automatic mode, and a
 * machine with nothing stored, always probe. The probe does not read the
 * time zone.
 *
 * @param stored - the region already on record, or undefined.
 * @param auto - persistent automatic mode; a stored region is probed again.
 * @returns the region, and whether this call measured the network.
 */
export async function resolveRegion(
  stored: Region | undefined,
  timeoutMs?: number,
  env?: NodeJS.ProcessEnv,
  auto = false,
): Promise<{ region: Region; probed: boolean }> {
  if (stored !== undefined && !auto) return { region: stored, probed: false }
  const region = await probeRegion(timeoutMs, env)
  const reason = stored === undefined ? 'no region on record' : 'automatic region check'
  logEvent('info', 'region', `${reason}; network check chose ${region}`)
  return { region, probed: true }
}

/** First candidate whose body comes back, or undefined when every one misses. */
async function raceRoutes(
  routes: readonly GithubRoute[],
  url: string,
  timeoutMs: number,
): Promise<GithubRoute | undefined> {
  if (routes.length === 0) return undefined
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  const ask = async (route: GithubRoute): Promise<GithubRoute> => {
    const res = await marketFetch(throughProxy(route, url), {
      signal: controller.signal,
      headers: { 'user-agent': 'dsh-market' },
    })
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
    await res.arrayBuffer()
    return route
  }
  try {
    return await Promise.any(routes.map(route => ask(route)))
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/**
 * Remember the fastest China route for each GitHub service.
 *
 * Called only while the effective region is China. Global keeps its direct
 * list; a winner here is a prefix or null, and a prefix that is not on the
 * global list cannot be moved to the front of it.
 */
export async function warmChinaGithubRoutes(
  timeoutMs = 2500,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const services: readonly GithubService[] = ['git', 'raw', 'avatar']
  await Promise.all(services.map(async service => {
    const routes = githubRoutesFor(service, 'china', env)
    const winner = await raceRoutes(routes, SERVICE_PROBE_URL[service], timeoutMs)
    if (winner !== undefined) rememberGithubRoute(service, winner)
  }))
}
