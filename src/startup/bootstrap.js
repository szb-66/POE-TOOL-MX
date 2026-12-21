import { reportStartupEvent } from '../utils/startupReporter.js'

// Let Chromium paint the themed startup placeholder while Vite loads the UI graph.
const mechanicFeedback = window.location?.hash?.split('?')[0] === '#/mechanic-feedback-overlay'
const startup = mechanicFeedback
  ? import('./mechanicFeedback.js').then(module => module.mountMechanicFeedback())
  : import('../main.js')
void startup.catch(error => {
  window.__bootstrapError = String(error?.message || error)
  reportStartupEvent('renderer-bootstrap-failed', error)
})
