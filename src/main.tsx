import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Sign-in lands on /?signed_in=<time> (a fresh URL, so never a stale cached
// page); tidy it away so it isn't bookmarked or shared.
const landing = new URL(window.location.href)
if (landing.searchParams.has('signed_in')) {
  landing.searchParams.delete('signed_in')
  window.history.replaceState({}, '', landing.pathname + landing.search + landing.hash)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
