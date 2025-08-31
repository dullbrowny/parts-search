// vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    watch: {
      ignored: [
        '**/meili_data/**',
        '**/meili-data/**',
        '**/meili_data/data.ms/**',
        '**/meili-data/data.ms/**'
      ],
    },
  },
})

