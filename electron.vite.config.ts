import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [
      {
        name: 'barebone-mac-input',
        writeBundle({ dir }) {
          if (process.platform !== 'darwin' || !dir) return
          const source = resolve('src/main/remote/mac-input.m')
          this.addWatchFile(source)
          execFileSync('/usr/bin/clang', [
            '-bundle',
            '-undefined',
            'dynamic_lookup',
            '-fobjc-arc',
            '-O2',
            '-framework',
            'AppKit',
            '-framework',
            'Carbon',
            '-framework',
            'CoreGraphics',
            '-framework',
            'ScreenCaptureKit',
            '-I',
            resolve(dirname(process.execPath), '../include/node'),
            source,
            '-o',
            resolve(dir, 'mac-input.node')
          ])
          // Check the actual binary in a fresh process, including on watch rebuilds.
          execFileSync(process.execPath, [
            '-e',
            "const driver = require(process.argv[1]); for (const name of ['front', 'capturePermission', 'checkDisplays', 'context', 'perform']) " +
              "if (typeof driver[name] !== 'function') throw new Error('Missing Mac input method ' + name)",
            resolve(dir, 'mac-input.node')
          ])
        }
      }
    ],
    // ws (the remote link's socket, main/remote/server.ts) tries its optional
    // native helpers, bufferutil and utf-8-validate, in a try. Bundled, a
    // missing one becomes an empty module that loads without failing, and the
    // first frame from a browser crashes the app. These are ws's own switches
    // for its JavaScript code instead.
    define: {
      'process.env.WS_NO_BUFFER_UTIL': JSON.stringify('1'),
      'process.env.WS_NO_UTF_8_VALIDATE': JSON.stringify('1')
    },
    // Dependencies are bundled in, not loaded from node_modules at runtime: one
    // file starts faster than hundreds of small ones read out of the asar.
    // ONNX Runtime and the terminal's pty are native
    // code, which cannot be bundled: they are dependencies the app ships (see
    // electron-builder.ts).
    build: {
      externalizeDeps: false,
      minify: true,
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // The speech engine's own process (main/speech).
          'speech-worker': resolve('src/main/speech/worker.ts')
        },
        // Lazily imported modules land next to index.js, not in chunks/: the main
        // process finds the renderer and preloads from import.meta.dirname
        // (../renderer), which must be out/main in every module.
        output: { chunkFileNames: '[name]-[hash].js' },
        external: ['onnxruntime-node', 'node-pty']
      }
    },
    resolve: {
      alias: {
        // Playwright's in-page runtime, bundled into the main process. Its package
        // does not export this file, so it is resolved by path (the version is pinned).
        'playwright-injected-script': resolve(
          'node_modules/playwright-core/lib/generated/injectedScriptSource.js'
        ),
        // Key names, codes and key codes of a US keyboard, for typing as key presses.
        'playwright-keyboard-layout': resolve(
          'node_modules/playwright-core/lib/server/usKeyboardLayout.js'
        )
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          // Imports nothing but `electron`, so it builds to one file: a sandboxed
          // preload cannot load other files.
          page: resolve('src/preload/page.ts'),
          // The agent orb's page, sandboxed too.
          orb: resolve('src/preload/orb.ts')
        },
        // Browser pages are sandboxed, and a sandboxed preload must be a plain
        // CommonJS script. `.cjs` because package.json declares "type": "module".
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()],
    build: {
      // electron-vite leaves output unminified by default; the renderer loads faster minified.
      minify: true,
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          // The agent orb over the browser page (main/orb.ts).
          orb: resolve('src/renderer/orb.html'),
          // The app in a browser through the remote link, and its pairing page (main/remote).
          web: resolve('src/renderer/web.html'),
          pair: resolve('src/renderer/pair.html'),
          parked: resolve('src/renderer/parked.html')
        }
      },
      // Fonts stay files: the page's CSP allows fonts from 'self', not data: URLs.
      assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined)
    }
  }
})
