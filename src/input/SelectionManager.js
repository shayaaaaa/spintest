export class SelectionManager {
  constructor(eventBus) {
    this.eventBus = eventBus;
    this.ids = new Set();
  }

  has(id) { return this.ids.has(id); }

  set(ids) {
    this.ids = new Set(ids);
    this._notify();
  }

  clear() {
    if (this.ids.size === 0) return;
    this.ids.clear();
    this._notify();
  }

  entities(store) {
    const out = [];
    for (const id of this.ids) {
      const e = store.get(id);
      if (e) out.push(e);
    }
    return out;
  }

  // Drops whatever no longer exists, or can no longer be seen.
  prune(store, lost = () => false) {
    let changed = false;
    for (const id of this.ids) {
      const e = store.get(id);
      if (!e || lost(e)) { this.ids.delete(id); changed = true; }
    }
    if (changed) this._notify();
  }

  _notify() {
    this.eventBus.emit('selectionChanged', { ids: this.ids });
  }
}
