const paths = {
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm5-1 5 5',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z',
  terminal: 'm5 7 5 5-5 5m8 0h6',
  server: 'M4 4h16v6H4zm0 10h16v6H4zM7 7h.01M7 17h.01',
  refresh: 'M20 10a8 8 0 1 0-2 8M20 4v6h-6',
  logout: 'M10 4H4v16h6m5-13 5 5-5 5m-7-5h12',
  chevron: 'm9 5 7 7-7 7',
  keyboard: 'M3 6h18v13H3zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 15h10',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true'); svg.classList.add('icon');
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', paths[name] || paths.terminal); svg.append(path);
  return svg;
}
