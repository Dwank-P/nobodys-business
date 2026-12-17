// Visuals for strategy board tokens (all original SVG).
const ROLE_PATHS = {
  tank: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6z"/>',
  healer: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  melee: '<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6M16 16l4 4M19 21l2-2"/>',
  ranged: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
};

export const TOKEN_DEFS = {
  boss: { label: 'Boss', group: 'Enemies', color: '#e5484d', scale: 2.1 },
  add: { label: 'Add', group: 'Enemies', color: '#f08c2e', scale: 1.1 },
  tank: { label: 'Tank', group: 'Raid', color: '#5b9dff', scale: 1 },
  healer: { label: 'Healer', group: 'Raid', color: '#45d483', scale: 1 },
  melee: { label: 'Melee', group: 'Raid', color: '#f0715f', scale: 1 },
  ranged: { label: 'Ranged', group: 'Raid', color: '#b98bff', scale: 1 },
  star: { label: 'Star', group: 'Markers', color: '#ffd93d', scale: 0.95 },
  circle: { label: 'Circle', group: 'Markers', color: '#ff9b2f', scale: 0.95 },
  diamond: { label: 'Diamond', group: 'Markers', color: '#c35bff', scale: 0.95 },
  triangle: { label: 'Triangle', group: 'Markers', color: '#4fd46b', scale: 0.95 },
  moon: { label: 'Moon', group: 'Markers', color: '#cfd8e6', scale: 0.95 },
  square: { label: 'Square', group: 'Markers', color: '#3e8cff', scale: 0.95 },
  cross: { label: 'Cross', group: 'Markers', color: '#ff4040', scale: 0.95 },
  skull: { label: 'Skull', group: 'Markers', color: '#f2f2f2', scale: 0.95 },
  text: { label: 'Text', group: 'Notes', color: '#ffffff', scale: 1 },
};

function marker(type, c) {
  switch (type) {
    case 'star': return `<path d="M12 2.5l2.9 6 6.6.8-4.9 4.5 1.3 6.5L12 17l-5.9 3.3 1.3-6.5L2.5 9.3l6.6-.8z" fill="${c}" stroke="#7a5a00" stroke-width="1"/>`;
    case 'circle': return `<circle cx="12" cy="12" r="8.5" fill="${c}" stroke="#7a3d00" stroke-width="1.2"/>`;
    case 'diamond': return `<path d="M12 2.5 20.5 12 12 21.5 3.5 12z" fill="${c}" stroke="#4d1470" stroke-width="1.2"/>`;
    case 'triangle': return `<path d="M12 3 21 20H3z" fill="${c}" stroke="#0f5a22" stroke-width="1.2"/>`;
    case 'moon': return `<path d="M15.5 3.5a8.5 8.5 0 1 0 5 13.5A7 7 0 0 1 15.5 3.5z" fill="${c}" stroke="#5a6478" stroke-width="1.2"/>`;
    case 'square': return `<rect x="4" y="4" width="16" height="16" rx="1.5" fill="${c}" stroke="#0b3a80" stroke-width="1.2"/>`;
    case 'cross': return `<path d="M5 3.5 12 10.5 19 3.5 20.5 5 13.5 12l7 7-1.5 1.5-7-7-7 7L3.5 19l7-7-7-7z" fill="${c}" stroke="#6e0000" stroke-width="1"/>`;
    case 'skull': return `<path d="M12 3c-4.7 0-8 3.2-8 7.4 0 2.6 1.2 4.4 3 5.4V19c0 .6.4 1 1 1h1.5v-2h1.5v2h2v-2h1.5v2H16c.6 0 1-.4 1-1v-3.2c1.8-1 3-2.8 3-5.4C20 6.2 16.7 3 12 3z" fill="${c}" stroke="#555" stroke-width="1"/><circle cx="9" cy="11" r="2" fill="#222"/><circle cx="15" cy="11" r="2" fill="#222"/><path d="M11.2 14.5h1.6l-.8 1.6z" fill="#222"/>`;
    default: return '';
  }
}

export function tokenSvg(type) {
  const d = TOKEN_DEFS[type] || TOKEN_DEFS.add;
  if (ROLE_PATHS[type]) {
    return `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="${d.color}" stroke="rgba(0,0,0,.55)" stroke-width="1.2"/>
      <circle cx="12" cy="12" r="11" fill="url(#none)" stroke="rgba(255,255,255,.35)" stroke-width=".8"/>
      <g transform="translate(5.4 5.4) scale(.55)" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ROLE_PATHS[type]}</g></svg>`;
  }
  if (type === 'boss') {
    return `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#3a0d10" stroke="${d.color}" stroke-width="1.6"/>
      <path d="M5 9 3 4l5 3M19 9l2-5-5 3" stroke="#ffcf8a" stroke-width="1.3" fill="none" stroke-linecap="round"/>
      <path d="M12 6c-3.6 0-6 2.4-6 5.4 0 1.9.9 3.2 2.2 4V18h7.6v-2.6c1.3-.8 2.2-2.1 2.2-4C18 8.4 15.6 6 12 6z" fill="${d.color}"/>
      <circle cx="9.7" cy="11.6" r="1.4" fill="#ffd27a"/><circle cx="14.3" cy="11.6" r="1.4" fill="#ffd27a"/></svg>`;
  }
  if (type === 'add') {
    return `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" fill="${d.color}" stroke="rgba(0,0,0,.6)" stroke-width="1.2"/><path d="M12 6.5v7" stroke="#2a1300" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="17" r="1.5" fill="#2a1300"/></svg>`;
  }
  if (type === 'text') return '<svg viewBox="0 0 24 24"><path d="M5 6h14M12 6v13" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>';
  return `<svg viewBox="0 0 24 24">${marker(type, d.color)}</svg>`;
}
