// DOM 播报器：把摘要文案写入对应的 ARIA live 区域。
// polite 区域承载正常/空结果合并摘要（role=status, aria-live=polite）；
// assertive 区域承载翻页失败（role=alert），两类消息互不覆盖语义。

export function createDomAnnouncer(options = {}) {
  const doc = options.doc || (typeof globalThis.document !== "undefined" ? globalThis.document : null);
  const politeId = options.politeId || "summary-live";
  const alertId = options.alertId || "alert-live";

  if (!doc) {
    return { announce() {}, clear() {}, politeRegion: null, alertRegion: null };
  }

  const politeRegion = doc.getElementById(politeId);
  const alertRegion = doc.getElementById(alertId);
  let sequence = 0;

  function write(region, message) {
    if (!region) return;
    region.textContent = message;
    sequence += 1;
    region.setAttribute("data-announcement-seq", String(sequence));
  }

  return {
    politeRegion,
    alertRegion,
    announce(message, meta = {}) {
      if (meta.tone === "assertive") {
        if (politeRegion) politeRegion.textContent = "";
        write(alertRegion, message);
      } else {
        if (alertRegion) alertRegion.textContent = "";
        write(politeRegion, message);
      }
      return message;
    },
    clear() {
      if (politeRegion) politeRegion.textContent = "";
      if (alertRegion) alertRegion.textContent = "";
    },
  };
}
