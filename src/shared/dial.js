/**
 * The study dial: a whole session drawn to scale as one ring. Focus is solid, breaks are fainter,
 * and time already spent goes dark as the hand moves round.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_RADIUS = 78;
const GAP = 0.006; // Space between segments, as a share of the ring

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

/** Focus and break segments as shares of the whole session, from 0 to 1. */
export function getDialSegments({ minutes, parts, breakMinutes }) {
  const rest = parts > 1 ? breakMinutes : 0;
  const total = minutes + (parts - 1) * rest;
  const segments = [];
  let at = 0;
  for (let i = 0; i < parts; i++) {
    const focusEnd = at + minutes / parts;
    segments.push({ start: at / total, end: focusEnd / total, isBreak: false });
    at = focusEnd;
    if (i < parts - 1 && rest > 0) {
      segments.push({ start: at / total, end: (at + rest) / total, isBreak: true });
      at += rest;
    }
  }
  return segments;
}

function arc(start, end, className) {
  return svgEl('circle', {
    class: className,
    cx: 100,
    cy: 100,
    r: RING_RADIUS,
    pathLength: 1,
    'stroke-dasharray': `${Math.max(0, end - start)} 2`,
    'stroke-dashoffset': -start
  });
}

/** Draws the dial. Leave `elapsed` (0 to 1) out for a session that has not started. */
export function drawDial(svg, plan, elapsed = null) {
  svg.setAttribute('viewBox', '0 0 200 200');

  const ticks = Array.from({ length: 60 }, (_, i) => {
    const angle = (i * Math.PI) / 30;
    const inner = i % 5 === 0 ? 91 : 94;
    return svgEl('line', {
      class: 'dial-tick',
      x1: 100 + inner * Math.sin(angle),
      y1: 100 - inner * Math.cos(angle),
      x2: 100 + 98 * Math.sin(angle),
      y2: 100 - 98 * Math.cos(angle)
    });
  });

  const ring = svgEl('g', { transform: 'rotate(-90 100 100)' });
  const segments = getDialSegments(plan);
  const gap = segments.length > 1 ? GAP / 2 : 0;
  const now = elapsed ?? 0;
  for (const { start, end, isBreak } of segments) {
    const kind = isBreak ? 'dial-break' : 'dial-focus';
    const from = start + gap;
    const to = end - gap;
    if (now > from) ring.append(arc(from, Math.min(to, now), `${kind} dial-spent`));
    if (now < to) ring.append(arc(Math.max(from, now), to, kind));
  }

  svg.replaceChildren(...ticks, ring);
  if (elapsed !== null) {
    svg.append(
      svgEl('line', {
        class: 'dial-hand',
        x1: 100,
        y1: 9,
        x2: 100,
        y2: 35,
        transform: `rotate(${now * 360} 100 100)`
      })
    );
  }
}

/** Draws a running session at the current time. */
export function drawSessionDial(svg, session, nowMs = Date.now()) {
  const elapsed = (nowMs - session.startedAt) / (session.endsAt - session.startedAt);
  drawDial(
    svg,
    { minutes: session.durationMinutes, parts: session.parts, breakMinutes: session.breakMinutes },
    Math.max(0, Math.min(1, elapsed))
  );
}
