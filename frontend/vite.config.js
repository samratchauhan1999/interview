import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Expose on all network interfaces so any device on the same WiFi
    // can open the Aegis UI at http://<your-mac-ip>:5173
    host: '0.0.0.0',
    port: 5173,
  },
})
