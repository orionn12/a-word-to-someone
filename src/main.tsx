import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import AdminApp from './AdminApp.tsx'

const isAdmin =
  location.hostname === 'admin.a-word-to-someone.studio-orionn.com' ||
  (import.meta.env.DEV && new URLSearchParams(location.search).has('admin'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isAdmin ? <AdminApp /> : <App />}
  </StrictMode>,
)
