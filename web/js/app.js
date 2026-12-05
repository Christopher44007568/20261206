import { ComponentStageApi } from './api.js';
import { TimelineController } from './controller.js';
import { DomView } from './view.js';
import { TimelineStore } from './timeline.js';

const root = document.getElementById('app');
if (!root) throw new Error('缺少 #app 挂载节点');

const store = new TimelineStore();
const api = new ComponentStageApi('');
const view = new DomView(root);
const controller = new TimelineController({ store, api, view });

window.componentTimeline = { store, api, view, controller };
controller.mount();

async function refreshApiStatus() {
  const statusElement = document.querySelector('#api-status');
  try {
    const health = await api.health();
    view.setApiStatus(true, `Go 处理器正常 · ${health.apiVersion} · ${health.stageLabel ?? '组件状环节'}`);
  } catch (error) {
    view.setApiStatus(false, 'Go 处理器不可用：请在项目根目录运行 `go run .`');
  }
}

refreshApiStatus();

window.addEventListener('pagehide', () => {
  controller.destroy();
});
