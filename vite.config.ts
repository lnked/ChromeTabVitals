import { defineConfig } from 'vite'
import { Resvg } from '@resvg/resvg-js'
import { readFileSync } from 'node:fs'
export default defineConfig({
  plugins: [
    {
      name: 'extension-icons',
      apply: 'build',
      buildStart() {
        for (const width of [16, 32, 48, 128]) {
          const svg = new Resvg(readFileSync('public/mark.svg'), {
            fitTo: { mode: 'width', value: width },
          })
          this.emitFile({
            type: 'asset',
            fileName: 'icon' + width + '.png',
            source: svg.render().asPng(),
          })
        }
      },
    },
  ],
  build: {
    target: 'chrome132',
    rollupOptions: {
      input: { popup: 'popup.html', options: 'options.html', background: 'src/background.ts' },
      output: { entryFileNames: '[name].js' },
    },
  },
})
