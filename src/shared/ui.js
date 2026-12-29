/**
 * Small helpers shared by the popup, settings and blocked page.
 */

export function applyTheme(theme) {
  try {
    localStorage.setItem('theme', theme); // For theme.js, which can't wait for the settings
  } catch {
    // Only costs a flash of the other theme
  }
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

export function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatClock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "Break", "Focus 2 of 4", or "Focus" for a session without breaks. */
export function getPhaseName({ onBreak, part, parts }) {
  if (onBreak) return 'Break';
  return parts > 1 ? `Focus ${part} of ${parts}` : 'Focus';
}

/** "45 min", "2 h", "1 h 20". */
export function formatLength(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${minutes} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest}`;
}
