// Runs before the first paint, so the chosen colours do not flash.
try {
  const { theme } = JSON.parse(localStorage.fathom || '{}')
  if (theme) document.documentElement.dataset.theme = theme
} catch { /* storage is blocked */ }
