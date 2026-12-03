// Apply the stored theme before first paint. src/theme.ts writes it.
try {
  var t = localStorage.getItem("theme")
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t
} catch {}
