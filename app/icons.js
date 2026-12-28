const paths = {
  sliders:
    '<path d="M3 7h4m5 0h9M3 17h10m5 0h3"/><circle cx="9.5" cy="7" r="2.45"/><circle cx="15.5" cy="17" r="2.45"/>',
  compare:
    '<path d="M12 2v20M9 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4M4 16l4-5 2 2m5 2 2-3 4 4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.3" stroke-width="2"/>',
  expand: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
  shrink: '<path d="M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  target:
    '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M2 12h3m14 0h3M12 2v3m0 14v3"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
  play: '<path d="M6 4q0-2 2-1l13 8q1.5 1 0 2L8 21q-2 1-2-1Z" fill="currentColor"/>',
  pause:
    '<rect x="5" y="3" width="4.5" height="18" rx="1.3" fill="currentColor"/><rect x="14.5" y="3" width="4.5" height="18" rx="1.3" fill="currentColor"/>',
  split: '<path d="m8 8-4 4 4 4m8-8 4 4-4 4M12 5v14"/>',
  x: '<path d="M5 5l14 14M5 19 19 5"/>',
  eye: '<path d="M2 12C8 2 16 2 22 12 16 22 8 22 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  reset: '<path d="M4 11a8 8 0 1 1 2 7M4 4v7h6"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
  download: '<path d="M12 2v13m-5-5 5 5 5-5m-14 6v4h18v-4"/>',
  lens: '<circle cx="12" cy="12" r="9.5"/><path d="m14 3 5 9M9 4l-5 9m0 4h11m5-9H9m11 5-5 8m-5 0-5-9"/>',
  altitude: '<path d="M3 19h18M5 15l7-11 7 11-7-3-7 3Z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M8 3v4m8-4v4M4 10h16"/>',
  drag: '<path d="M3 12h18m-3-3 3 3-3 3M6 9l-3 3 3 3m6-12v18m-3-3 3 3 3-3M9 6l3-3 3 3"/>',
  scroll: '<rect x="5" y="2" width="14" height="20" rx="7"/><path d="M12 6v4"/>',
}

export function icon(el, name) {
  el.querySelector('svg')?.remove()
  el.insertAdjacentHTML(
    'afterbegin',
    '<svg viewBox="0 0 24 24" aria-hidden="true">' + paths[name] + '</svg>',
  )
}
document.querySelectorAll('[data-icon]').forEach((el) => icon(el, el.dataset.icon))
