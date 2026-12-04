// Fixed rows, bounded DOM; preserves the visible scroll offset during snapshots.
export class VirtualRows {
  constructor(element, render, height = 28) {
    this.element = element; this.render = render; this.height = height; this.rows = [];
    this.content = document.createElement('div'); this.content.className = 'virtual-content'; element.replaceChildren(this.content);
    this.onScroll = () => this.paint(); element.addEventListener('scroll', this.onScroll);
    this.observer = new ResizeObserver(() => this.paint()); this.observer.observe(element);
  }
  set(rows, reset = true) { this.rows = rows; if (reset) this.element.scrollTop = 0; this.paint(); }
  paint() {
    this.content.style.height = `${this.rows.length * this.height}px`;
    const start = Math.max(0, Math.floor(this.element.scrollTop / this.height) - 5);
    const end = Math.min(this.rows.length, start + Math.ceil(this.element.clientHeight / this.height) + 12);
    this.content.replaceChildren();
    for (let i = start; i < end; i++) {
      const row = this.render(this.rows[i], i); row.classList.add('virtual-row'); row.style.top = `${i * this.height}px`; row.style.height = `${this.height}px`; this.content.append(row);
    }
  }
  reveal(index) { this.element.scrollTop = Math.max(0, index * this.height - this.element.clientHeight / 2); this.paint(); }
  destroy() { this.observer.disconnect(); this.element.removeEventListener('scroll', this.onScroll); }
}
export function el(tag, className = '', text = '') { const node = document.createElement(tag); node.className = className; node.textContent = text; return node; }
export function button(label, action, className = '') { const node = el('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node; }
