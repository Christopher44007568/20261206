import { bootstrapWorkbench } from "./workbench.js";

bootstrapWorkbench().catch((error) => {
  const status = document.querySelector("#server-status");
  if (status) {
    status.textContent = "API 连接失败";
    status.className = "badge error";
  }
  const flash = document.querySelector("#flash");
  if (flash) {
    flash.className = "flash show error";
    flash.textContent = `工作台初始化失败：${error.message}`;
  }
  console.error(error);
});
