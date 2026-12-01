import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Activity-rail market page top inset.
 *
 * Windows/Linux AppFrame already clears the caption with .frame padding-top and
 * still publishes --dsh-frame-top-clearance for overlays. Adding that variable
 * into .panelHost again produced a second blank band under the menu bar.
 * Clearance belongs only on macOS hiddenInset, matching plugin-manager / image-gen.
 */
describe('market panelHost top padding', () => {
  const css = readFileSync(
    new URL('../packages/taichi-dshmarket/src/client/Market.module.css', import.meta.url),
    'utf8',
  )
  const bundle = readFileSync(
    new URL('../packages/taichi-dshmarket/client/client.js', import.meta.url),
    'utf8',
  )

  function cssRule(source: string, selector: string): string {
    const start = source.indexOf(selector)
    expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0)
    const open = source.indexOf('{', start)
    const close = source.indexOf('}', open)
    return source.slice(open + 1, close)
  }

  it('keeps a fixed content inset and scopes frame clearance to darwin', () => {
    const base = cssRule(css, '\n.panelHost {')
    expect(base).toMatch(/padding:\s*20px 0 0/)
    expect(base).not.toMatch(/padding(?:-top)?:\s*calc\([^;]*--dsh-frame-top-clearance/)

    const darwin = cssRule(
      css,
      ":global(html[data-platform='darwin']:not([data-fullscreen='true'])) .panelHost {",
    )
    expect(darwin).toMatch(/padding-top:\s*calc\(20px \+ var\(--dsh-frame-top-clearance, 48px\)\)/)
  })

  it('ships the same contract in the built client bundle', () => {
    expect(bundle).toContain('padding:20px 0 0')
    expect(bundle).not.toContain('padding:calc(28px + var(--dsh-frame-top-clearance')
    expect(bundle).toContain('html[data-platform=darwin]:not([data-fullscreen=true])')
    expect(bundle).toContain('padding-top:calc(20px + var(--dsh-frame-top-clearance,48px))')
  })
})
