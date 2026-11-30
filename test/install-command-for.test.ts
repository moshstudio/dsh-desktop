import { describe, expect, it } from 'vitest'
import {
  installCommandFor,
  isDesktopManagedProfile,
} from '../packages/taichi-dshmarket/src/client/market-data'

const CATALOG = 'dsh plugin --profile web add taichi-dsh-official-doc'

describe('isDesktopManagedProfile', () => {
  it('recognizes desktop and desktop-* names', () => {
    expect(isDesktopManagedProfile('desktop')).toBe(true)
    expect(isDesktopManagedProfile('desktop-safe-mode')).toBe(true)
    expect(isDesktopManagedProfile('Desktop')).toBe(true)
    expect(isDesktopManagedProfile('web')).toBe(false)
  })
})

describe('installCommandFor', () => {
  it('marks desktop profiles unusable so the catalog CLI is not offered', () => {
    expect(installCommandFor(CATALOG, 'desktop')).toEqual({ command: null, unusable: true })
    expect(installCommandFor(CATALOG, 'desktop-safe-mode')).toEqual({ command: null, unusable: true })
  })

  it('does not expose a copyable web command before the host profile is known', () => {
    expect(installCommandFor(CATALOG, null)).toEqual({ command: null, unusable: true })
    expect(installCommandFor(CATALOG, '')).toEqual({ command: null, unusable: true })
  })

  it('rewrites the profile token for non-desktop profiles', () => {
    expect(installCommandFor(CATALOG, 'web')).toEqual({ command: CATALOG, unusable: false })
    expect(installCommandFor(CATALOG, 'work')).toEqual({
      command: 'dsh plugin --profile work add taichi-dsh-official-doc',
      unusable: false,
    })
  })

  it('hides bare package names on desktop too', () => {
    expect(installCommandFor('taichi-dsh-official-doc', 'desktop')).toEqual({
      command: null,
      unusable: true,
    })
  })

  it('passes through bare commands on non-desktop profiles', () => {
    expect(installCommandFor('taichi-dsh-official-doc', 'web')).toEqual({
      command: 'taichi-dsh-official-doc',
      unusable: false,
    })
  })
})

