window.LP_SCENES = [
  {
    id: "profile",
    title: "昵称资料卡",
    cssFile: "profile-card.css",
    summary: "头像间距、昵称、在线状态和主按钮的左右边/边框迁移。",
    markup: `
      <div class="profile-scene" data-scene-root>
        <article class="profile-card" aria-label="昵称资料卡">
          <div class="profile-avatar" aria-hidden="true">AL</div>
          <div class="profile-main">
            <div class="profile-name-row">
              <span class="profile-nickname" data-role="nickname" dir="ltr">Ada Lovelace</span>
              <span class="profile-handle" data-role="nickname-handle" dir="ltr">@ada_lovelace</span>
              <span class="profile-tag">CSS</span>
              <span class="profile-status">● 在线</span>
            </div>
            <p class="profile-bio">昵称和账号保持 LTR；外层切换 RTL 后，逻辑边距与起始边框会镜像。</p>
            <div class="profile-actions">
              <button class="profile-btn primary" type="button">关注</button>
              <button class="profile-btn" type="button">消息</button>
            </div>
          </div>
        </article>
      </div>`
  },
  {
    id: "chat",
    title: "双向聊天气泡",
    cssFile: "chat-thread.css",
    summary: "接收/发送气泡用 auto 左右外边距和左右边框表达归属。",
    markup: `
      <div class="chat-scene" data-scene-root>
        <div class="chat-thread">
          <div class="chat-message incoming">
            <span class="chat-nickname latin" data-role="nickname" dir="ltr">@sara_chen</span>
            <p class="chat-text">物理 left 边框在 RTL 下仍固定在左侧。</p>
            <div class="chat-meta">09:24</div>
          </div>
          <div class="chat-message outgoing">
            <span class="chat-nickname latin" data-role="nickname" dir="ltr">@Ada_Lovelace</span>
            <p class="chat-text">迁移为 inline-start/end 后，气泡会随方向重新排列。</p>
            <div class="chat-meta">09:25</div>
          </div>
          <div class="chat-reply">
            <input class="chat-reply-input" type="text" placeholder="输入消息…" readonly>
            <button class="chat-send" type="button">发送</button>
          </div>
        </div>
      </div>`
  },
  {
    id: "code",
    title: "代码片段",
    cssFile: "code-snippet.css",
    summary: "代码块强制 LTR；卡片边框、复制按钮和定位标记迁移为逻辑属性。",
    markup: `
      <div class="code-scene" data-scene-root>
        <div class="code-card">
          <div class="code-toolbar">
            <span class="code-filename" data-role="code-filename" dir="ltr">profile-card.css</span>
            <div class="code-actions">
              <span class="code-badge">LOGICAL</span>
              <button class="code-copy" type="button">复制</button>
            </div>
          </div>
          <pre class="code-block" data-role="code" dir="ltr"><code><span class="code-line"><span class="code-selector">.profile-card</span> {</span>
<span class="code-line">  <span class="code-property">margin-left</span>: <span class="code-value">16px</span>;</span>
<span class="code-line">  <span class="code-property">border-right</span>: <span class="code-value">2px solid #1d4ed8</span>;</span>
<span class="code-line">}</span></code></pre>
          <div class="code-position-demo">
            <span class="code-position-marker">left: 10px</span>
          </div>
        </div>
      </div>`
  }
];
