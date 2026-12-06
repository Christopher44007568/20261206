import { TIMER_KINDS } from "./timer-tracker.js";

export const SCENARIO_TIMER_IDS = Object.freeze({
  clockInterval: "TMR-CLOCK-1",
  clockTimeout: "TMR-CLOCK-2",
  feedPoll: "TMR-FEED-1",
  feedRetry: "TMR-FEED-2",
  chartFrame: "TMR-CHART-1",
  chartResize: "TMR-CHART-2",
  telemetryInterval: "TMR-TELEMETRY-1",
});

const LOCATIONS = Object.freeze({
  clockCleanup: "ClockCard#dispose() → clearInterval(TMR-CLOCK-1) / clearTimeout(TMR-CLOCK-2)",
  feedPollCleanup: "LegacyFeed#dispose() → clearInterval(TMR-FEED-1)",
  feedRetryCleanup: "LegacyFeed#cancelRetry() → clearTimeout(TMR-FEED-2)（未接入 dispose）",
  chartFrameCleanup: "ChartPanel#stopFrame() → cancelAnimationFrame(TMR-CHART-1)（未接入 dispose）",
  chartResizeCleanup: "ChartPanel#dispose() → clearTimeout(TMR-CHART-2)",
  telemetryCleanup: "TelemetryWidget#unmount() → SharedTelemetryBus.release(TMR-TELEMETRY-1)（句柄由外部总线持有）",
});

class DemoComponent {
  constructor(registry, target, definition) {
    this.registry = registry;
    this.target = target;
    this.id = definition.id;
    this.name = definition.name;
    this.description = definition.description;
    this.expectedCleanup = definition.expectedCleanup || null;
    this.mounted = false;
    this.timerIds = [];
  }

  mount() {
    this.registry.registerOwner({
      id: this.id,
      name: this.name,
      componentPath: "web/scenario.js",
      expectedCleanup: this.expectedCleanup,
    });
    this.registry.mountOwner(this.id);
    this.mounted = true;
    this.onCreate();
  }

  createTimer(kind, callback, delay, meta = {}) {
    return this.registry.runWithOwner(this.id, () => {
      const createName = TIMER_KINDS[kind].createName;
      let handle;
      if (meta.loopKey) {
        handle = this.registry.withRecordMeta(meta, () => this.target[createName](callback, delay));
      } else {
        handle = this.registry.withRecordMeta(meta, () => this.target[createName](callback, delay));
      }
      const record = this.registry.findByHandle(kind, handle);
      if (record && !this.timerIds.includes(record.id)) this.timerIds.push(record.id);
      return { handle, record };
    });
  }

  stopTimerId(id, source = "component-cleanup") {
    return this.registry.stop(id, { source, actor: this.id, confirmed: true });
  }

  unmount() {
    try {
      this.onDispose?.();
    } finally {
      this.registry.unmountOwner(this.id);
      this.mounted = false;
    }
  }

  attemptRecreateMissing() {
    if (!this.mounted) {
      return this.createTimer("timeout", () => {}, 1000, {
        label: `${this.name} 卸载后尝试补建的遗漏定时器`,
        purpose: "验证组件卸载后禁止重建",
      });
    }
    return null;
  }
}

class ClockCard extends DemoComponent {
  constructor(registry, target) {
    super(registry, target, {
      id: "CMP-CLOCK",
      name: "ClockCard 时钟卡片",
      description: "同时创建秒针 interval 和延迟刷新 timeout，卸载时两个句柄都在清理点中。",
      expectedCleanup: LOCATIONS.clockCleanup,
    });
    this.ticks = 0;
    this.refreshDone = false;
  }

  onCreate() {
    this.createTimer("interval", () => { this.ticks += 1; }, 1000, {
      id: SCENARIO_TIMER_IDS.clockInterval,
      label: "时钟秒针 interval",
      purpose: "每秒更新 ClockCard 时间",
      expectedCleanup: { id: "clean-clock-interval", label: LOCATIONS.clockCleanup, method: "clearInterval", location: "web/scenario.js:ClockCard#dispose" },
    });
    this.createTimer("timeout", () => { this.refreshDone = true; }, 5000, {
      id: SCENARIO_TIMER_IDS.clockTimeout,
      label: "时钟延迟刷新 timeout",
      purpose: "挂载 5 秒后刷新时区数据",
      expectedCleanup: { id: "clean-clock-timeout", label: LOCATIONS.clockCleanup, method: "clearTimeout", location: "web/scenario.js:ClockCard#dispose" },
    });
  }

  onDispose() {
    this.stopTimerId(SCENARIO_TIMER_IDS.clockInterval);
    this.stopTimerId(SCENARIO_TIMER_IDS.clockTimeout);
  }
}

class LegacyFeedPanel extends DemoComponent {
  constructor(registry, target) {
    super(registry, target, {
      id: "CMP-FEED",
      name: "LegacyFeedPanel 旧信息流",
      description: "dispose 只清理轮询 interval；失败重试 timeout 的清理方法存在但未接入卸载流程。",
      expectedCleanup: `${LOCATIONS.feedPollCleanup}；${LOCATIONS.feedRetryCleanup}`,
    });
    this.pollCount = 0;
    this.retryCount = 0;
  }

  onCreate() {
    this.createTimer("interval", () => { this.pollCount += 1; }, 1200, {
      id: SCENARIO_TIMER_IDS.feedPoll,
      label: "信息流轮询 interval",
      purpose: "每 1.2 秒拉取旧信息流",
      expectedCleanup: { id: "clean-feed-poll", label: LOCATIONS.feedPollCleanup, method: "clearInterval", location: "web/scenario.js:LegacyFeedPanel#dispose" },
    });
    this.createTimer("timeout", () => { this.retryCount += 1; }, 8000, {
      id: SCENARIO_TIMER_IDS.feedRetry,
      label: "信息流失败重试 timeout（遗漏）",
      purpose: "轮询失败后的 8 秒重试",
      expectedCleanup: { id: "clean-feed-retry", label: LOCATIONS.feedRetryCleanup, method: "clearTimeout", location: "web/scenario.js:LegacyFeedPanel#cancelRetry" },
    });
  }

  cancelRetry() {
    return this.stopTimerId(SCENARIO_TIMER_IDS.feedRetry, "component-cancel-retry");
  }

  onDispose() {
    this.stopTimerId(SCENARIO_TIMER_IDS.feedPoll);
  }
}

class ChartPanel extends DemoComponent {
  constructor(registry, target) {
    super(registry, target, {
      id: "CMP-CHART",
      name: "ChartPanel 图表面板",
      description: "rAF 绘制循环与 resize timeout；dispose 清理 resize，但漏停动画帧循环。",
      expectedCleanup: `${LOCATIONS.chartFrameCleanup}；${LOCATIONS.chartResizeCleanup}`,
    });
    this.frames = 0;
    this.resizeCount = 0;
  }

  onCreate() {
    const frame = () => {
      this.frames += 1;
      if (this.loopRunning) this.scheduleFrame();
    };
    this.loopRunning = true;
    this.scheduleFrame = () => {
      this.createTimer("raf", frame, 0, {
        id: SCENARIO_TIMER_IDS.chartFrame,
        loopKey: SCENARIO_TIMER_IDS.chartFrame,
        label: "图表绘制 rAF 循环（遗漏）",
        purpose: "持续重绘 ChartPanel 折线",
        expectedCleanup: { id: "clean-chart-frame", label: LOCATIONS.chartFrameCleanup, method: "cancelAnimationFrame", location: "web/scenario.js:ChartPanel#stopFrame" },
      });
    };
    this.scheduleFrame();
    this.createTimer("timeout", () => { this.resizeCount += 1; }, 250, {
      id: SCENARIO_TIMER_IDS.chartResize,
      label: "图表 resize 防抖 timeout",
      purpose: "窗口变化后 250ms 重排图表",
      expectedCleanup: { id: "clean-chart-resize", label: LOCATIONS.chartResizeCleanup, method: "clearTimeout", location: "web/scenario.js:ChartPanel#dispose" },
    });
  }

  stopFrame() {
    this.loopRunning = false;
    return this.stopTimerId(SCENARIO_TIMER_IDS.chartFrame, "component-stop-frame");
  }

  onDispose() {
    this.stopTimerId(SCENARIO_TIMER_IDS.chartResize);
  }
}

export class SharedTelemetryBus {
  constructor(registry, target) {
    this.registry = registry;
    this.target = target;
    this.ticks = 0;
    this.handle = null;
    this.recordId = SCENARIO_TIMER_IDS.telemetryInterval;
    this.holder = {
      id: "HOLDER-TELEMETRY-BUS",
      name: "SharedTelemetryBus 共享遥测总线",
      role: "外部代码持有 interval 句柄",
      note: "该模块独立于 TelemetryWidget 生命周期，卸载组件后仍可能继续上报。",
    };
  }

  start(ownerId) {
    this.registry.runWithOwner(ownerId, () => {
      this.handle = this.registry.withRecordMeta({
        id: this.recordId,
        label: "共享遥测 interval（外部持有）",
        purpose: "每 3 秒向遥测通道上报心跳",
        externalHolders: [this.holder],
        expectedCleanup: { id: "clean-telemetry", label: LOCATIONS.telemetryCleanup, method: "clearInterval", location: "web/scenario.js:SharedTelemetryBus#start" },
      }, () => this.target.setInterval(() => { this.ticks += 1; }, 3000));
    });
    return this.registry.get(this.recordId);
  }

  release() {
    return this.registry.stop(this.recordId, { source: "external-bus-release", actor: this.holder.id, confirmed: true });
  }
}

class TelemetryWidget extends DemoComponent {
  constructor(registry, target, bus) {
    super(registry, target, {
      id: "CMP-TELEMETRY",
      name: "TelemetryWidget 遥测组件",
      description: "挂载时启动共享总线；组件卸载不会释放外部总线持有的 interval，清理前必须确认。",
      expectedCleanup: LOCATIONS.telemetryCleanup,
    });
    this.bus = bus;
  }

  onCreate() {
    this.bus.start(this.id);
  }

  onDispose() {
    this.bus.widgetAttached = false;
  }
}

export function createDemoScenario(registry, options = {}) {
  const target = options.target || globalThis;
  const clock = new ClockCard(registry, target);
  const feed = new LegacyFeedPanel(registry, target);
  const chart = new ChartPanel(registry, target);
  const bus = new SharedTelemetryBus(registry, target);
  const telemetry = new TelemetryWidget(registry, target, bus);
  const components = [clock, feed, chart, telemetry];

  return {
    ids: SCENARIO_TIMER_IDS,
    components,
    clock,
    feed,
    chart,
    telemetry,
    bus,
    mountAll() {
      for (const component of components) component.mount();
    },
    unmountAll() {
      for (const component of [...components].reverse()) component.unmount();
    },
    getComponent(id) {
      return components.find((component) => component.id === id) || null;
    },
    recreateMissing(id) {
      return this.getComponent(id)?.attemptRecreateMissing();
    },
  };
}
