// @vitest-environment jsdom
/** Shipped PDF.js entry points stay on the compatibility build that older WebView2 and WKWebView engines can run. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { workerSource } from '../src/client/pdf/assets.ts'

const require = createRequire(import.meta.url)

/** The proposal method PDF.js 6 calls; TypeScript's standard library does not declare it yet. */
function installed(): boolean {
  return typeof Reflect.get(Map.prototype, 'getOrInsertComputed') === 'function'
}

/** Simulate a webview engine whose Map lacks the proposal method. */
function withoutCompatibilityMethod(): void {
  expect(Reflect.deleteProperty(Map.prototype, 'getOrInsertComputed')).toBe(true)
  expect(installed()).toBe(false)
}

describe('PDF.js compatibility build', () => {
  it('installs the Map methods the engine needs from runtime.ts', async () => {
    // Node's bundled V8 predates the proposal, like the webview engines that failed to open PDFs.
    withoutCompatibilityMethod()
    await import('../src/client/pdf/runtime.ts')
    expect(installed()).toBe(true)
  })

  it('installs them again from the text-layer viewer that text.ts loads', async () => {
    // text.ts imports the engine before the viewer; the engine module already ran, so only the viewer can restore the method.
    withoutCompatibilityMethod()
    await import('../src/client/pdf/text.ts')
    expect(installed()).toBe(true)
  })

  it('inlines the compatibility worker rather than the default build', () => {
    const compatibilityWorker = readFileSync(require.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'), 'utf8')
    expect(workerSource).toBe(compatibilityWorker)
  })
})
