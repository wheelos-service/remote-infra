import { createRoot } from 'react-dom/client'
import './shadcn.css'
import './dashboard.css'
import './camera.css'
import App from './App'

const root = createRoot(document.getElementById('app')!)
root.render(<App />)
