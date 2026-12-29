/**
 * Runs before the page is drawn, so a chosen theme doesn't flash the other one first.
 * A classic script on purpose: modules only run once the page has been read.
 */
try {
  const theme = localStorage.getItem('theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.setAttribute('data-theme', theme);
} catch {
  // Storage can be blocked in Chrome's settings. The page then sets the theme a moment later.
}

// Pages stay hidden until they are filled in. Show them anyway if that takes too long.
setTimeout(() => document.body?.classList.remove('loading'), 1500);
