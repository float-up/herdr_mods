// Session-only, bounded keyword history. Never persist queries via shared/localStorage.
export class SearchHistory {
  constructor(entries = []) {
    this.entries = entries;
    this.reset();
  }

  reset() { this.snapshot = null; this.index = -1; this.draft = ''; this.recalled = null; }

  edit(value) {
    if (value !== this.recalled) this.reset();
  }

  remember(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096) return;
    const old = this.entries.indexOf(value);
    if (old >= 0) this.entries.splice(old, 1);
    this.entries.unshift(value);
    this.entries.length = Math.min(this.entries.length, 50);
  }

  step(value, direction) {
    this.edit(value);
    if (!this.snapshot) {
      if (direction > 0) return value;
      this.snapshot = this.entries.filter(entry => entry !== value);
      this.draft = value;
      this.remember(value);
    }
    this.index = Math.max(-1, Math.min(this.snapshot.length - 1, this.index + (direction < 0 ? 1 : -1)));
    this.recalled = this.index < 0 ? this.draft : this.snapshot[this.index];
    return this.recalled;
  }
}

export function sessionHistory(kind) {
  const store = globalThis[Symbol.for('herdr.searchHistory.v1')] ??= {};
  return new SearchHistory(store[kind] ??= []);
}

export const HISTORY_CONTEXT = 'SearchKeywordHistory || (SearchKeywordHistory > Input)';
export const HISTORY_KEYS = [['up', 'previous'], ['down', 'next']];
