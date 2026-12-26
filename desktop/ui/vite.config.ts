import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [react(), tailwind()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: '../workbench/ui-dist',
    emptyOutDir: true,
    modulePreload: false,
    rolldownOptions: {
      input: { index: fileURLToPath(new URL('./index.html', import.meta.url)), 'git-workbench': fileURLToPath(new URL('./src/git-workbench.tsx', import.meta.url)) },
      output: { entryFileNames: chunk => chunk.name === 'git-workbench' ? 'assets/git-workbench.js' : 'assets/[name]-[hash].js' },
    },
  },
})
