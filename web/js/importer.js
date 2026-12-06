// 输入法组合模块的对象导入去重。
// 身份判定优先使用对象自身 id；无 id 时退化为引用相等。
// 已删除对象的身份从存活集合移除，因此删除后再次导入不会被误判为重复。

function identityOf(obj) {
  if (obj && typeof obj === 'object' && obj.id !== undefined && obj.id !== null) {
    return `id:${String(obj.id)}`;
  }
  return `ref:${referenceKey(obj)}`;
}

const refRegistry = new WeakMap();
let refSeq = 0;

function referenceKey(obj) {
  if (typeof obj !== 'object' || obj === null) return String(obj);
  let key = refRegistry.get(obj);
  if (!key) {
    refSeq += 1;
    key = `r${refSeq}`;
    refRegistry.set(obj, key);
  }
  return key;
}

export class CompositionObjectStore {
  constructor() {
    this.objects = new Map(); // identity -> 存活对象
    this.order = [];
  }

  has(obj) {
    return this.objects.has(identityOf(obj));
  }

  // 删除原始对象：移除身份后，同名对象可重新导入。
  remove(obj) {
    const identity = identityOf(obj);
    if (!this.objects.has(identity)) return false;
    this.objects.delete(identity);
    this.order = this.order.filter((item) => identityOf(item) !== identity);
    return true;
  }

  // 导入前按对象身份去重；重复对象跳过并计入 skipped。
  importAll(incoming) {
    const added = [];
    const skipped = [];
    for (const obj of incoming) {
      const identity = identityOf(obj);
      if (this.objects.has(identity)) {
        skipped.push({ identity, object: obj, reason: 'duplicate' });
        continue;
      }
      this.objects.set(identity, obj);
      this.order.push(obj);
      added.push(obj);
    }
    return {
      added,
      skipped,
      total: incoming.length,
      stored: this.order.length,
    };
  }

  list() {
    return this.order.slice();
  }

  clear() {
    this.objects.clear();
    this.order = [];
  }
}
