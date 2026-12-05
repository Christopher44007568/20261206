/**
 * 基于稳定 recordId 的选择模型。
 * 筛选切换会改变可见列表，但选择集合只认 recordId，
 * 因此跨筛选、翻页后同一条记录仍保持选中状态。
 */
export class SelectionModel {
  constructor() {
    /** @type {Set<string>} */
    this._selected = new Set();
  }

  select(recordId) {
    this._selected.add(String(recordId));
  }

  deselect(recordId) {
    this._selected.delete(String(recordId));
  }

  toggle(recordId) {
    const id = String(recordId);
    if (this._selected.has(id)) {
      this._selected.delete(id);
      return false;
    }
    this._selected.add(id);
    return true;
  }

  isSelected(recordId) {
    return this._selected.has(String(recordId));
  }

  /** 当前可见记录中处于选中状态的 id，顺序跟随可见列表。 */
  visibleSelection(visibleIds) {
    return visibleIds.map(String).filter((id) => this._selected.has(id));
  }

  clear() {
    this._selected.clear();
  }

  values() {
    return [...this._selected];
  }

  get count() {
    return this._selected.size;
  }
}
