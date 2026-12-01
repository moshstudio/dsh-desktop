import { describe, expect, it } from 'vitest'
import { asRegionChoice } from '../packages/taichi-dshmarket/src/regions.ts'
import {
  decideRegion,
  probeFromTasks,
  resolveRegion,
  type ProbeCompletion,
  type ProbeTask,
} from '../packages/taichi-dshmarket/src/region-probe.ts'

function task(completion: ProbeCompletion, delayMs: number, fail = false): ProbeTask {
  return {
    completion,
    run: signal => new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (fail) reject(new Error('miss'))
        else resolve()
      }, delayMs)
      const onAbort = (): void => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }),
  }
}

describe('region probe decision', () => {
  it('accepts auto as a region choice and rejects anything else', () => {
    expect(asRegionChoice('auto')).toBe('auto')
    expect(asRegionChoice('global')).toBe('global')
    expect(asRegionChoice('china')).toBe('china')
    expect(asRegionChoice('europe')).toBeNull()
    expect(asRegionChoice('')).toBeNull()
    expect(asRegionChoice(null)).toBeNull()
  })

  it('does not read the time zone', () => {
    const completions: ProbeCompletion[] = [
      { kind: 'npm', region: 'global' },
      { kind: 'github', route: 'direct' },
    ]
    const previous = process.env.TZ
    process.env.TZ = 'Asia/Shanghai'
    const inChina = decideRegion(completions)
    process.env.TZ = 'America/Los_Angeles'
    const abroad = decideRegion(completions)
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
    expect(inChina).toBe('global')
    expect(abroad).toBe(inChina)
  })

  it('keeps a pinned region without probing', async () => {
    await expect(resolveRegion('global', 20, process.env, false)).resolves.toEqual({ region: 'global', probed: false })
    await expect(resolveRegion('china', 20, process.env, false)).resolves.toEqual({ region: 'china', probed: false })
  })

  it('picks china when the china npm registry answers first', async () => {
    const started = Date.now()
    const region = await probeFromTasks([
      task({ kind: 'npm', region: 'china' }, 30),
      task({ kind: 'npm', region: 'global' }, 800),
      task({ kind: 'github', route: 'direct' }, 800),
      task({ kind: 'github', route: 'proxy' }, 800),
    ], 2000)
    expect(region).toBe('china')
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('picks china when a GitHub proxy beats the direct request and npm does not', async () => {
    const started = Date.now()
    const region = await probeFromTasks([
      task({ kind: 'npm', region: 'global' }, 20, true),
      task({ kind: 'npm', region: 'china' }, 20, true),
      task({ kind: 'github', route: 'proxy' }, 30),
      task({ kind: 'github', route: 'direct' }, 800),
    ], 2000)
    expect(region).toBe('china')
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('picks global when the official npm registry and direct GitHub answer first', async () => {
    const started = Date.now()
    const region = await probeFromTasks([
      task({ kind: 'npm', region: 'global' }, 20),
      task({ kind: 'npm', region: 'china' }, 800),
      task({ kind: 'github', route: 'direct' }, 30),
      task({ kind: 'github', route: 'proxy' }, 800),
    ], 2000)
    expect(region).toBe('global')
    expect(Date.now() - started).toBeLessThan(400)
  })

  it('picks global when only the direct GitHub request answers', async () => {
    const region = await probeFromTasks([
      task({ kind: 'npm', region: 'global' }, 10, true),
      task({ kind: 'npm', region: 'china' }, 10, true),
      task({ kind: 'github', route: 'direct' }, 20),
      task({ kind: 'github', route: 'proxy' }, 800),
    ], 2000)
    expect(region).toBe('global')
  })

  it('stays global when every probe misses', async () => {
    const region = await probeFromTasks([
      task({ kind: 'npm', region: 'global' }, 5, true),
      task({ kind: 'npm', region: 'china' }, 5, true),
      task({ kind: 'github', route: 'direct' }, 5, true),
      task({ kind: 'github', route: 'proxy' }, 5, true),
    ], 2000)
    expect(region).toBe('global')
  })
})
