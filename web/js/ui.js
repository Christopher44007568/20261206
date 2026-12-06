export function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

let modalResolver = null;

export function showModal({ kicker = "需要确认", title, message = "", details = "", options = [] }) {
  if (modalResolver) modalResolver({ value: null });
  const root = document.getElementById("modal-root");
  root.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head">
        <div class="modal-kicker">${escapeHTML(kicker)}</div>
        <h2 class="modal-title" id="modal-title">${escapeHTML(title)}</h2>
      </div>
      <div class="modal-body">
        <div>${escapeHTML(message)}</div>
        ${details ? `<div class="modal-details">${escapeHTML(details)}</div>` : ""}
      </div>
      <div class="modal-actions"></div>
    </div>`;
  const actions = root.querySelector(".modal-actions");
  for (const option of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = option.kind || "secondary";
    button.textContent = option.label;
    button.addEventListener("click", () => finishModal({ value: option.value }));
    actions.appendChild(button);
  }
  root.classList.add("open");
  const first = actions.querySelector(".primary") || actions.querySelector("button");
  first?.focus();
  return new Promise((resolve) => {
    modalResolver = resolve;
  });
}

export function finishModal(result = { value: null }) {
  const root = document.getElementById("modal-root");
  root.classList.remove("open");
  root.innerHTML = "";
  const resolver = modalResolver;
  modalResolver = null;
  resolver?.(result);
}

export function toast(message, type = "") {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "toast-root";
    root.className = "toast-root";
    document.body.appendChild(root);
  }
  const item = document.createElement("div");
  item.className = `toast ${type}`.trim();
  item.textContent = message;
  root.appendChild(item);
  setTimeout(() => item.remove(), 3300);
}
