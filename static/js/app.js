(() => {
  "use strict";

  const STORAGE_KEY = "xuexi-assistant:v1";
  const ACTIVE_KEY = "xuexi-assistant:active";
  const MAX_CONVERSATIONS = 30;
  const MAX_MESSAGE_LENGTH = 4000;
  const SESSION_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
  const DEFAULT_MODEL = "Qwen3.8-Flash";

  const ICONS = {
    book: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 7.3C9.9 5.8 7.2 5.3 4.2 5.6v12.6c3-.3 5.7.2 7.8 1.7 2.1-1.5 4.8-2 7.8-1.7V5.6c-3-.3-5.7.2-7.8 1.7Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 7.3v12.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    history: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.2 7.5h11.6c.7 0 1.2.5 1.2 1.2v8.1c0 .7-.5 1.2-1.2 1.2H6.2c-.7 0-1.2-.5-1.2-1.2V8.7c0-.7.5-1.2 1.2-1.2Z" stroke="currentColor" stroke-width="1.7"/><path d="M8.3 7.5V6.2c0-.8.6-1.4 1.4-1.4h4.6c.8 0 1.4.6 1.4 1.4v1.3M8 11.3h8M8 14.5h5.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.5 7.5h13M9.2 7.5V5.8c0-.6.5-1.1 1.1-1.1h3.4c.6 0 1.1.5 1.1 1.1v1.7M7.5 7.5l.7 10.1c0 .7.6 1.2 1.3 1.2h5c.7 0 1.3-.5 1.3-1.2l.7-10.1M10.2 11v4.5M13.8 11v4.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="8.5" y="8.5" width="10" height="11" rx="2.2" stroke="currentColor" stroke-width="1.7"/><path d="M15.5 8.5V7c0-1.2-.9-2.1-2.1-2.1H7c-1.2 0-2.1.9-2.1 2.1v7.1c0 1.2.9 2.1 2.1 2.1h1.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 12.5 4 4 8-9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 8v5M12 16.6v.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-width="1.7"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-width="1.7"/><path d="M12 7.6V12l3 1.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    empty: '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M24 13.5C19.5 10 13.3 9.2 7 10.2v23c6.3-1 12.5-.2 17 3.3 4.5-3.5 10.7-4.3 17-3.3v-23c-6.3-1-12.5-.2-17-3.3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M24 13.5v23M14 18.5c2.3 0 4.4.5 6.2 1.5M14 24c2.3 0 4.4.5 6.2 1.5M34 18.5c-2.3 0-4.4.5-6.2 1.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  };

  const dom = {
    sidebar: document.getElementById("sidebar"),
    sidebarBackdrop: document.getElementById("sidebarBackdrop"),
    sidebarClose: document.getElementById("sidebarClose"),
    menuBtn: document.getElementById("menuBtn"),
    newChatBtn: document.getElementById("newChatBtn"),
    historyList: document.getElementById("historyList"),
    historyCount: document.getElementById("historyCount"),
    topbarTitle: document.getElementById("topbarTitle"),
    servicePill: document.getElementById("servicePill"),
    serviceText: document.getElementById("serviceText"),
    chatScroll: document.getElementById("chatScroll"),
    welcome: document.getElementById("welcome"),
    conversation: document.getElementById("conversation"),
    composerForm: document.getElementById("composerForm"),
    composer: document.querySelector(".composer"),
    messageInput: document.getElementById("messageInput"),
    charCount: document.getElementById("charCount"),
    sendBtn: document.getElementById("sendBtn"),
    toast: document.getElementById("toast"),
  };

  const state = {
    conversations: loadConversations(),
    activeId: null,
    busy: false,
    controller: null,
    stickToBottom: true,
    toastTimer: 0,
    health: { configured: false, model: DEFAULT_MODEL, checked: false },
  };

  /* ───────────────────────── Utilities ───────────────────────── */

  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    const random = Math.random().toString(36).slice(2, 12);
    return `c-${Date.now().toString(36)}-${random}`;
  }

  function safeSessionId(value) {
    return typeof value === "string" && SESSION_PATTERN.test(value) ? value : null;
  }

  function makeError(message, code, requestId, retryable = true) {
    const error = new Error(message || "请求失败，请稍后重试。");
    error.code = code || "unknown_error";
    error.requestId = requestId || null;
    error.retryable = retryable;
    return error;
  }

  function showToast(message) {
    window.clearTimeout(state.toastTimer);
    dom.toast.textContent = message;
    dom.toast.classList.add("show");
    state.toastTimer = window.setTimeout(() => {
      dom.toast.classList.remove("show");
    }, 2200);
  }

  /* ───────────────────────── Persistence ───────────────────────── */

  function normaliseStoredMessage(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.role !== "user" && raw.role !== "assistant") return null;
    if (typeof raw.content !== "string" || !raw.content.trim()) return null;
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : makeId(),
      role: raw.role,
      content: raw.content,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    };
  }

  function normaliseStoredConversation(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.messages)) return null;
    const messages = raw.messages.map(normaliseStoredMessage).filter(Boolean);
    if (!messages.length) return null;
    const now = Date.now();
    const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : makeId(),
      title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : titleFromText(messages[0].content),
      createdAt,
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
      sessionId: safeSessionId(raw.sessionId),
      messages,
    };
  }

  function loadConversations() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      const seen = new Set();
      return parsed
        .map(normaliseStoredConversation)
        .filter((conversation) => {
          if (!conversation || seen.has(conversation.id)) return false;
          seen.add(conversation.id);
          return true;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATIONS);
    } catch {
      return [];
    }
  }

  function serialisableConversation(conversation) {
    return {
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      sessionId: safeSessionId(conversation.sessionId),
      messages: conversation.messages
        .filter(
          (message) =>
            (message.role === "user" || message.role === "assistant") &&
            typeof message.content === "string" &&
            message.content.trim(),
        )
        .map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.createdAt,
        })),
    };
  }

  function persist() {
    state.conversations.sort((a, b) => b.updatedAt - a.updatedAt);
    let items = state.conversations
      .slice(0, MAX_CONVERSATIONS)
      .map(serialisableConversation)
      .filter((conversation) => conversation.messages.length > 0);

    while (items.length >= 0) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
        return;
      } catch {
        if (!items.length) return;
        items = items.slice(0, -1);
      }
    }
  }

  function rememberActiveConversation() {
    try {
      if (state.activeId) {
        window.localStorage.setItem(ACTIVE_KEY, state.activeId);
      } else {
        window.localStorage.removeItem(ACTIVE_KEY);
      }
    } catch {
      /* 浏览器禁用存储时，当前会话仍可正常使用。 */
    }
  }

  function titleFromText(text) {
    const compact = String(text).replace(/\s+/g, " ").trim();
    return compact.length > 24 ? `${compact.slice(0, 24)}…` : compact || "新的学习对话";
  }

  function formatRelativeTime(timestamp) {
    const diff = Math.max(0, Date.now() - timestamp);
    const minute = 60 * 1000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < minute) return "刚刚";
    if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
    if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
    if (diff < 2 * day) return "昨天";
    const date = new Date(timestamp);
    const now = new Date();
    if (date.getFullYear() === now.getFullYear()) {
      return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
    }
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  /* ───────────────────────── Markdown renderer ───────────────────────── */

  const ESCAPES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]);
  }

  function renderTex(expression, displayMode) {
    if (!window.katex || typeof window.katex.renderToString !== "function") return null;
    try {
      return window.katex.renderToString(expression.trim(), {
        displayMode: Boolean(displayMode),
        throwOnError: false,
        strict: "ignore",
        trust: false,
        output: "html",
        errorColor: "#a34f31",
      });
    } catch {
      return null;
    }
  }

  function looksLikeInlineMath(expression) {
    const value = expression.trim();
    if (!value || value.length > 500 || /[\n\r]/.test(value)) return false;
    // Require a clear mathematical signal for single-dollar delimiters so
    // ordinary currency such as "$10 ... $20" is not mistaken for a formula.
    return /\\[A-Za-z]+|[\^_{}=<>]|\\[,;!]/.test(value);
  }

  function renderInline(raw) {
    const protectedHtml = [];
    const protect = (html) => {
      const token = `\uE000H${protectedHtml.length}\uE001`;
      protectedHtml.push(html);
      return token;
    };

    let working = String(raw);
    // Inline code is protected before math so `$...$` inside code stays literal.
    working = working.replace(/`([^`\n]+)`/g, (_, code) => protect(`<code>${escapeHtml(code)}</code>`));

    // Display math delimiters accepted by common Chinese LLM outputs.
    working = working.replace(/\$\$([^$\n]+?)\$\$/g, (original, expression) => {
      const html = renderTex(expression, true);
      return html ? protect(html) : original;
    });
    working = working.replace(/\\\[([^\n]+?)\\\]/g, (original, expression) => {
      const html = renderTex(expression, true);
      return html ? protect(html) : original;
    });
    working = working.replace(/\\\(([^\n]+?)\\\)/g, (original, expression) => {
      const html = renderTex(expression, false);
      return html ? protect(html) : original;
    });
    // Single-dollar inline math is enabled only when a math operator/command is present.
    working = working.replace(/(^|[^\\$])\$([^$\n]+?)\$(?!\$)/g, (original, prefix, expression) => {
      if (!looksLikeInlineMath(expression)) return original;
      const html = renderTex(expression, false);
      return html ? prefix + protect(html) : original;
    });

    let text = escapeHtml(working);
    text = text.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
    text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    text = text.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    text = text.replace(/\uE000H(\d+)\uE001/g, (_, index) => protectedHtml[Number(index)] || "");
    return text;
  }

  function splitTableRow(line) {
    let value = line.trim();
    if (value.startsWith("|")) value = value.slice(1);
    if (value.endsWith("|")) value = value.slice(0, -1);
    return value.split("|").map((cell) => cell.trim());
  }

  function tableAlignments(separatorLine) {
    const cells = splitTableRow(separatorLine);
    if (!cells.length || !cells.every((cell) => /^:?-{3,}:?$/.test(cell))) return null;
    return cells.map((cell) => {
      if (cell.startsWith(":") && cell.endsWith(":")) return "center";
      if (cell.endsWith(":")) return "right";
      return "left";
    });
  }

  function renderCodeBlock(code, language) {
    const label = escapeHtml((language || "text").toLowerCase());
    return (
      '<div class="code-block"><div class="code-head"><span>' +
      label +
      '</span><button type="button" class="code-copy" data-copy-code>复制</button></div><pre><code>' +
      escapeHtml(code) +
      "</code></pre></div>"
    );
  }

  function renderMarkdown(source) {
    const lines = String(source == null ? "" : source).replace(/\r\n?/g, "\n").split("\n");
    const html = [];
    let index = 0;

    function isFence(line) {
      return /^\s{0,3}```\s*[\w.+#-]*\s*$/.test(line);
    }

    function isHeading(line) {
      return /^\s{0,3}#{1,4}\s+.+$/.test(line);
    }

    function isRule(line) {
      return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
    }

    function isQuote(line) {
      return /^\s{0,3}>\s?/.test(line);
    }

    function listMatch(line) {
      return line.match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);
    }

    function isBlockStart(position) {
      const line = lines[position];
      if (line == null) return true;
      if (!line.trim()) return true;
      if (isFence(line) || isHeading(line) || isRule(line) || isQuote(line) || listMatch(line)) {
        return true;
      }
      if (
        line.includes("|") &&
        position + 1 < lines.length &&
        tableAlignments(lines[position + 1])
      ) {
        return true;
      }
      return false;
    }

    while (index < lines.length) {
      const line = lines[index];

      if (!line.trim()) {
        index += 1;
        continue;
      }

      const fenceMatch = line.match(/^\s{0,3}```\s*([\w.+#-]*)\s*$/);
      if (fenceMatch) {
        const codeLines = [];
        index += 1;
        while (index < lines.length && !/^\s{0,3}```\s*$/.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        html.push(renderCodeBlock(codeLines.join("\n"), fenceMatch[1]));
        continue;
      }

      const headingMatch = line.match(/^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        html.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
        index += 1;
        continue;
      }

      if (isRule(line)) {
        html.push("<hr>");
        index += 1;
        continue;
      }

      if (isQuote(line)) {
        const quoted = [];
        while (index < lines.length && isQuote(lines[index])) {
          quoted.push(lines[index].replace(/^\s{0,3}>\s?/, ""));
          index += 1;
        }
        html.push(`<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`);
        continue;
      }

      const firstListItem = listMatch(line);
      if (firstListItem) {
        const ordered = /^\d/.test(firstListItem[2]);
        const startNumber = ordered ? Math.max(1, parseInt(firstListItem[2], 10) || 1) : 1;
        const items = [];
        while (index < lines.length) {
          const item = listMatch(lines[index]);
          if (!item || /^\d/.test(item[2]) !== ordered) break;
          let content = item[3];
          const depth = Math.min(2, Math.floor(item[1].replace(/\t/g, "  ").length / 2));
          index += 1;
          while (index < lines.length && lines[index].trim() && !isBlockStart(index)) {
            content += `\n${lines[index].trim()}`;
            index += 1;
          }
          const depthClass = depth > 0 ? ` class="list-depth-${depth}"` : "";
          items.push(`<li${depthClass}>${renderInline(content).replace(/\n/g, "<br>")}</li>`);
        }
        if (ordered) {
          const startAttribute = startNumber !== 1 ? ` start="${startNumber}"` : "";
          html.push(`<ol${startAttribute}>${items.join("")}</ol>`);
        } else {
          html.push(`<ul>${items.join("")}</ul>`);
        }
        continue;
      }

      if (line.includes("|") && index + 1 < lines.length) {
        const alignments = tableAlignments(lines[index + 1]);
        if (alignments) {
          const headers = splitTableRow(line);
          const columnCount = headers.length;
          const alignClass = (position) => {
            const alignment = alignments[position] || "left";
            return alignment === "left" ? "" : ` class="align-${alignment}"`;
          };
          const headHtml = headers
            .map((cell, position) => `<th${alignClass(position)}>${renderInline(cell)}</th>`)
            .join("");
          index += 2;
          const rows = [];
          while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
            const cells = splitTableRow(lines[index]);
            const rowHtml = [];
            for (let column = 0; column < columnCount; column += 1) {
              rowHtml.push(`<td${alignClass(column)}>${renderInline(cells[column] || "")}</td>`);
            }
            rows.push(`<tr>${rowHtml.join("")}</tr>`);
            index += 1;
          }
          html.push(
            `<div class="table-scroll"><table><thead><tr>${headHtml}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`,
          );
          continue;
        }
      }

      const paragraph = [line];
      index += 1;
      while (index < lines.length && !isBlockStart(index)) {
        paragraph.push(lines[index]);
        index += 1;
      }
      html.push(`<p>${paragraph.map(renderInline).join("<br>")}</p>`);
    }

    return html.join("\n");
  }

  /* ───────────────────────── Rendering ───────────────────────── */

  function getActiveConversation() {
    return state.conversations.find((conversation) => conversation.id === state.activeId) || null;
  }

  function getConversation(id) {
    return state.conversations.find((conversation) => conversation.id === id) || null;
  }

  function renderSidebar() {
    const conversations = state.conversations
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_CONVERSATIONS);
    dom.historyCount.textContent = String(conversations.length);
    dom.historyList.replaceChildren();

    if (!conversations.length) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.innerHTML = `${ICONS.empty}<p>还没有学习记录<br>问出第一个问题吧</p>`;
      dom.historyList.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    conversations.forEach((conversation) => {
      const item = document.createElement("div");
      item.className = "history-item";
      item.dataset.id = conversation.id;
      if (conversation.id === state.activeId) item.classList.add("active");

      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "history-open";
      openButton.dataset.action = "open";
      openButton.title = conversation.title;
      openButton.innerHTML =
        '<span class="history-icon">' +
        ICONS.history +
        '</span><span class="history-copy"><span class="history-title"></span><span class="history-time"></span></span>';
      openButton.querySelector(".history-title").textContent = conversation.title;
      openButton.querySelector(".history-time").textContent = formatRelativeTime(conversation.updatedAt);

      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "history-delete";
      deleteButton.dataset.action = "delete";
      deleteButton.setAttribute("aria-label", `删除对话：${conversation.title}`);
      deleteButton.title = "删除对话";
      deleteButton.innerHTML = ICONS.trash;

      item.append(openButton, deleteButton);
      fragment.appendChild(item);
    });
    dom.historyList.appendChild(fragment);
  }

  function assistantAvatarMarkup() {
    return (
      '<div class="assistant-avatar" aria-hidden="true">' +
      '<svg viewBox="0 0 32 32" fill="none"><path d="M16 10.4c-2.4-1.8-5.7-2.5-9.3-2.1v14c3.6-.4 6.9.3 9.3 2.1 2.4-1.8 5.7-2.5 9.3-2.1v-14c-3.6-.4-6.9.3-9.3 2.1Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M16 10.4v14M20 12.6c1.2-.3 2.5-.4 3.8-.3M20 16.2c1.2-.3 2.5-.4 3.8-.3M8.2 12.3c1.3-.1 2.6 0 3.8.3M8.2 15.9c1.3-.1 2.6 0 3.8.3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></div>'
    );
  }

  function buildErrorElement(message) {
    const error = message.error || {
      code: "unknown_error",
      message: "请求失败，请稍后重试。",
      retryable: true,
    };
    const stopped = error.code === "stopped";
    const box = document.createElement("div");
    box.className = `assistant-error${stopped ? " stopped" : ""}`;
    box.setAttribute("role", stopped ? "status" : "alert");

    const icon = document.createElement("span");
    icon.className = "error-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = stopped ? ICONS.clock : ICONS.alert;

    const copy = document.createElement("span");
    copy.className = "error-copy";
    const messageText = document.createElement("span");
    messageText.className = "error-message";
    messageText.textContent = error.message;
    copy.appendChild(messageText);
    if (error.requestId) {
      const reference = document.createElement("span");
      reference.className = "error-reference";
      reference.textContent = `请求 ID · ${error.requestId}`;
      copy.appendChild(reference);
    }

    box.append(icon, copy);
    if (error.retryable) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "retry-btn";
      retry.dataset.retry = "true";
      retry.textContent = stopped ? "重新生成" : "重试";
      box.appendChild(retry);
    }
    return box;
  }

  function createAssistantElement(message) {
    const article = document.createElement("article");
    article.className = "message message-assistant";
    article.dataset.messageId = message.id;
    article.innerHTML =
      assistantAvatarMarkup() +
      '<div class="assistant-main"><div class="assistant-label"><span class="assistant-name">学习助手</span><span class="assistant-model"></span></div><div class="assistant-card"><div class="assistant-content"></div></div></div>';

    article.querySelector(".assistant-name").textContent = "学习助手";
    article.querySelector(".assistant-model").textContent = state.health.model || DEFAULT_MODEL;

    const card = article.querySelector(".assistant-card");
    const content = article.querySelector(".assistant-content");
    if (message.pending && !message.content) {
      content.classList.add("thinking");
      content.setAttribute("aria-label", "学习助手正在思考");
      content.innerHTML = '<span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
    } else {
      content.innerHTML = renderMarkdown(message.content || "");
      if (message.streaming && !message.error) content.classList.add("streaming");
    }

    if (message.error) {
      card.appendChild(buildErrorElement(message));
    }

    if (!message.pending && message.content) {
      const actions = document.createElement("div");
      actions.className = "message-actions";
      const copyButton = document.createElement("button");
      copyButton.type = "button";
      copyButton.className = "copy-btn";
      copyButton.dataset.copy = "true";
      copyButton.innerHTML = `${ICONS.copy}<span>复制回答</span>`;
      actions.appendChild(copyButton);
      card.appendChild(actions);
    }
    return article;
  }

  function createUserElement(message) {
    const article = document.createElement("article");
    article.className = "message message-user";
    article.dataset.messageId = message.id;
    const bubble = document.createElement("div");
    bubble.className = "user-bubble";
    bubble.textContent = message.content;
    article.appendChild(bubble);
    return article;
  }

  function createMessageElement(message) {
    return message.role === "assistant" ? createAssistantElement(message) : createUserElement(message);
  }

  function renderConversation(conversation, forceBottom = true) {
    dom.welcome.hidden = true;
    dom.conversation.hidden = false;
    dom.topbarTitle.textContent = conversation.title || "新的学习对话";
    dom.conversation.replaceChildren();
    const fragment = document.createDocumentFragment();
    conversation.messages.forEach((message) => {
      fragment.appendChild(createMessageElement(message));
    });
    dom.conversation.appendChild(fragment);
    if (forceBottom) {
      state.stickToBottom = true;
      window.requestAnimationFrame(() => {
        dom.chatScroll.scrollTop = dom.chatScroll.scrollHeight;
      });
    }
  }

  function showWelcome() {
    dom.conversation.hidden = true;
    dom.conversation.replaceChildren();
    dom.welcome.hidden = false;
    dom.topbarTitle.textContent = "新对话";
    dom.chatScroll.scrollTop = 0;
    state.stickToBottom = true;
  }

  function findMessageElement(messageId) {
    return Array.from(dom.conversation.querySelectorAll(".message")).find(
      (element) => element.dataset.messageId === messageId,
    );
  }

  function replaceAssistantElement(conversation, message) {
    if (!conversation || conversation.id !== state.activeId) return;
    const existing = findMessageElement(message.id);
    if (existing) existing.replaceWith(createAssistantElement(message));
  }

  function paintStreamingMessage(conversation, message) {
    if (!conversation || conversation.id !== state.activeId) return;
    const existing = findMessageElement(message.id);
    if (!existing) return;
    const content = existing.querySelector(".assistant-content");
    if (!content) return;
    content.classList.remove("thinking");
    content.removeAttribute("aria-label");
    content.classList.add("streaming");
    content.innerHTML = renderMarkdown(message.content);
    if (state.stickToBottom) {
      dom.chatScroll.scrollTop = dom.chatScroll.scrollHeight;
    }
  }

  function applyModelLabel() {
    const label = state.health.model || DEFAULT_MODEL;
    dom.conversation.querySelectorAll(".assistant-model").forEach((element) => {
      element.textContent = label;
    });
  }

  /* ───────────────────────── Service status ───────────────────────── */

  function setServiceState(status, text, title) {
    dom.servicePill.dataset.state = status;
    dom.serviceText.textContent = text;
    dom.servicePill.title = title || text;
  }

  async function refreshHealth() {
    setServiceState("checking", "正在连接", "正在检查服务状态");
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 7000);
    try {
      const response = await fetch("/api/health", {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("health request failed");
      const data = await response.json();
      state.health.model =
        typeof data.model === "string" && data.model.trim() ? data.model.trim() : DEFAULT_MODEL;
      state.health.configured = Boolean(data.configured);
      state.health.checked = true;
      applyModelLabel();
      if (state.health.configured) {
        setServiceState("ready", "百炼服务已就绪", `后端配置已就绪 · ${state.health.model}`);
      } else {
        setServiceState(
          "unconfigured",
          "服务尚未配置",
          "后端尚未完成百炼服务配置，请联系服务管理员",
        );
      }
    } catch {
      state.health.checked = true;
      setServiceState("offline", "服务连接失败", "无法连接 Flask 后端，请确认服务已启动");
    } finally {
      window.clearTimeout(timer);
    }
  }

  /* ───────────────────────── Chat streaming ───────────────────────── */

  async function readErrorResponse(response) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    const detail = data && data.error && typeof data.error === "object" ? data.error : {};
    let fallback = "请求没有成功，请稍后重试。";
    if (response.status === 413) fallback = "消息内容过大，请精简后再试。";
    if (response.status === 429) fallback = "提问得有点快，稍等片刻再试。";
    if (response.status >= 500) fallback = "服务暂时开小差了，请稍后重试。";
    return makeError(
      typeof detail.message === "string" && detail.message ? detail.message : fallback,
      typeof detail.code === "string" ? detail.code : `http_${response.status}`,
      typeof detail.request_id === "string" ? detail.request_id : null,
    );
  }

  function handleSseBlock(block, onEvent) {
    let eventName = "message";
    const dataLines = [];
    block.split("\n").forEach((rawLine) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(":")) return;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || "message";
      } else if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    });
    if (!dataLines.length) return;
    let payload;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    onEvent(eventName, payload);
  }

  async function consumeSse(body, onEvent) {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          buffer = buffer.replace(/\r\n/g, "\n");
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            handleSseBlock(block, onEvent);
            boundary = buffer.indexOf("\n\n");
          }
        }
        if (done) break;
      }
      buffer += decoder.decode();
      buffer = buffer.replace(/\r\n/g, "\n");
      if (buffer.trim()) handleSseBlock(buffer, onEvent);
    } finally {
      reader.releaseLock();
    }
  }

  function normaliseStreamError(data) {
    if (!data || typeof data !== "object") {
      return makeError("回答生成中断，请稍后重试。", "stream_error", null);
    }
    return makeError(
      typeof data.message === "string" ? data.message : "回答生成中断，请稍后重试。",
      typeof data.code === "string" ? data.code : "stream_error",
      typeof data.request_id === "string" ? data.request_id : null,
    );
  }

  function cancelStream() {
    if (state.controller) state.controller.abort();
  }

  async function sendMessage(rawText, options = {}) {
    if (state.busy) return;
    const text = String(rawText == null ? "" : rawText).trim();
    if (!text) {
      showToast("先输入你想问的问题吧");
      return;
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      showToast(`问题请控制在 ${MAX_MESSAGE_LENGTH} 字以内`);
      return;
    }

    let conversation = getActiveConversation();
    if (!conversation) {
      const now = Date.now();
      conversation = {
        id: makeId(),
        title: titleFromText(text),
        createdAt: now,
        updatedAt: now,
        sessionId: null,
        messages: [],
      };
      state.conversations.unshift(conversation);
      state.activeId = conversation.id;
    }

    if (!options.retry) {
      conversation.messages.push({
        id: makeId(),
        role: "user",
        content: text,
        createdAt: Date.now(),
      });
      if (!conversation.title || conversation.title === "新对话") {
        conversation.title = titleFromText(text);
      }
    }

    const assistantMessage = {
      id: makeId(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      pending: true,
      streaming: false,
      error: null,
    };
    conversation.messages.push(assistantMessage);
    conversation.updatedAt = Date.now();
    state.stickToBottom = true;

    const controller = new AbortController();
    state.busy = true;
    state.controller = controller;
    rememberActiveConversation();
    persist();
    renderSidebar();
    renderConversation(conversation, true);
    updateComposerState();

    try {
      const payload = { message: text };
      if (safeSessionId(conversation.sessionId)) {
        payload.session_id = conversation.sessionId;
      }

      let response;
      try {
        response = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (networkError) {
        if (networkError && networkError.name === "AbortError") throw networkError;
        throw makeError("无法连接到学习助手服务，请检查网络后重试。", "network_error", null);
      }

      if (!response.ok) throw await readErrorResponse(response);
      if (!response.body) throw makeError("浏览器无法读取流式回答，请更换浏览器后重试。", "stream_unsupported", null);

      let finished = false;
      let streamFailure = null;

      await consumeSse(response.body, (eventName, data) => {
        if (eventName === "meta") {
          const sessionId = safeSessionId(data && data.session_id);
          if (sessionId) {
            conversation.sessionId = sessionId;
            persist();
          }
          return;
        }
        if (eventName === "delta") {
          if (data && typeof data.text === "string" && data.text) {
            assistantMessage.pending = false;
            assistantMessage.streaming = true;
            assistantMessage.content += data.text;
            paintStreamingMessage(conversation, assistantMessage);
          }
          return;
        }
        if (eventName === "done") {
          const sessionId = safeSessionId(data && data.session_id);
          if (sessionId) conversation.sessionId = sessionId;
          finished = true;
          assistantMessage.pending = false;
          assistantMessage.streaming = false;
          return;
        }
        if (eventName === "error") {
          streamFailure = normaliseStreamError(data);
        }
      });

      if (streamFailure) throw streamFailure;
      if (!finished) {
        throw makeError("连接提前中断了，请重试一次。", "stream_interrupted", null);
      }
      if (!assistantMessage.content.trim()) {
        throw makeError("这次没有收到回答，请再试一次。", "empty_response", null);
      }
    } catch (caught) {
      const wasAborted =
        (caught && caught.name === "AbortError") || controller.signal.aborted === true;
      assistantMessage.pending = false;
      assistantMessage.streaming = false;
      if (wasAborted) {
        const hasPartialAnswer = Boolean(assistantMessage.content.trim());
        assistantMessage.error = {
          code: "stopped",
          message: hasPartialAnswer ? "已停止生成，你可以复制上面的部分内容。" : "已停止生成。",
          requestId: null,
          retryable: !hasPartialAnswer,
        };
      } else {
        const error =
          caught instanceof Error
            ? caught
            : makeError("请求失败，请稍后重试。", "unknown_error", null);
        assistantMessage.error = {
          code: error.code || "unknown_error",
          message: error.message || "请求失败，请稍后重试。",
          requestId: error.requestId || null,
          retryable: error.retryable !== false,
        };
        if (error.code === "invalid_session" || error.code === "session_expired") {
          conversation.sessionId = null;
        }
        if (error.code === "not_configured") {
          state.health.configured = false;
          setServiceState(
            "unconfigured",
            "服务尚未配置",
            "后端尚未完成百炼服务配置，请联系服务管理员",
          );
        } else if (error.code === "upstream_auth_error") {
          setServiceState("offline", "服务鉴权失败", "后端百炼服务鉴权失败，请联系服务管理员");
        }
      }
    } finally {
      if (state.controller === controller) state.controller = null;
      state.busy = false;
      if (getConversation(conversation.id)) {
        conversation.updatedAt = Date.now();
        persist();
        renderSidebar();
        replaceAssistantElement(conversation, assistantMessage);
      }
      updateComposerState();
      if (getActiveConversation() && getActiveConversation().id === conversation.id) {
        window.requestAnimationFrame(() => {
          if (state.stickToBottom) dom.chatScroll.scrollTop = dom.chatScroll.scrollHeight;
        });
      }
    }
  }

  function retryLastAnswer() {
    if (state.busy) return;
    const conversation = getActiveConversation();
    if (!conversation) return;

    let errorIndex = -1;
    for (let position = conversation.messages.length - 1; position >= 0; position -= 1) {
      const message = conversation.messages[position];
      if (message.role === "assistant" && message.error) {
        errorIndex = position;
        break;
      }
    }
    if (errorIndex < 0) return;

    let userText = "";
    for (let position = errorIndex - 1; position >= 0; position -= 1) {
      const message = conversation.messages[position];
      if (message.role === "user") {
        userText = message.content;
        break;
      }
    }
    if (!userText) return;

    conversation.messages.splice(errorIndex, 1);
    persist();
    sendMessage(userText, { retry: true });
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function" && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const helper = document.createElement("textarea");
    helper.className = "clipboard-helper";
    helper.value = text;
    helper.setAttribute("readonly", "");
    document.body.appendChild(helper);
    helper.select();
    const succeeded = document.execCommand("copy");
    helper.remove();
    if (!succeeded) throw new Error("copy failed");
  }

  function flashCopied(button, originalMarkup, label) {
    button.innerHTML = `${ICONS.check}<span>已复制</span>`;
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.innerHTML = originalMarkup;
      if (label) button.setAttribute("aria-label", label);
    }, 1600);
  }

  async function handleConversationClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const retryButton = target.closest("[data-retry]");
    if (retryButton) {
      retryLastAnswer();
      return;
    }

    const codeCopyButton = target.closest("[data-copy-code]");
    if (codeCopyButton) {
      const code = codeCopyButton.closest(".code-block")?.querySelector("pre code");
      if (!code) return;
      try {
        await writeClipboard(code.textContent || "");
        flashCopied(codeCopyButton, "复制");
      } catch {
        showToast("复制失败，请手动选择文本复制");
      }
      return;
    }

    const copyButton = target.closest("[data-copy]");
    if (copyButton) {
      const article = copyButton.closest(".message");
      const conversation = getActiveConversation();
      const message = conversation?.messages.find((item) => item.id === article?.dataset.messageId);
      if (!message || !message.content) return;
      try {
        await writeClipboard(message.content);
        flashCopied(copyButton, `${ICONS.copy}<span>复制回答</span>`);
      } catch {
        showToast("复制失败，请手动选择文本复制");
      }
    }
  }

  /* ───────────────────────── UI actions ───────────────────────── */

  function resizeTextarea() {
    dom.messageInput.style.height = "auto";
    const nextHeight = Math.min(dom.messageInput.scrollHeight, 148);
    dom.messageInput.style.height = `${Math.max(nextHeight, 29)}px`;
    dom.messageInput.style.overflowY = dom.messageInput.scrollHeight > 148 ? "auto" : "hidden";
  }

  function updateComposerState() {
    const length = dom.messageInput.value.length;
    dom.charCount.textContent = length >= 3200 ? `${length}/${MAX_MESSAGE_LENGTH}` : "";
    dom.charCount.classList.toggle("near-limit", length >= 3600);
    dom.composer.classList.toggle("streaming", state.busy);
    if (state.busy) {
      dom.sendBtn.disabled = false;
      dom.sendBtn.setAttribute("aria-label", "停止生成");
      dom.sendBtn.title = "停止生成";
    } else {
      dom.sendBtn.disabled = !dom.messageInput.value.trim();
      dom.sendBtn.setAttribute("aria-label", "发送消息");
      dom.sendBtn.title = "发送";
    }
  }

  function openSidebar() {
    dom.sidebar.classList.add("open");
    dom.sidebarBackdrop.classList.add("open");
    dom.menuBtn.setAttribute("aria-expanded", "true");
    dom.sidebarClose.focus({ preventScroll: true });
  }

  function closeSidebar(returnFocus = false) {
    const wasOpen = dom.sidebar.classList.contains("open");
    dom.sidebar.classList.remove("open");
    dom.sidebarBackdrop.classList.remove("open");
    dom.menuBtn.setAttribute("aria-expanded", "false");
    if (returnFocus && wasOpen) dom.menuBtn.focus({ preventScroll: true });
  }

  function startNewConversation() {
    if (state.busy) cancelStream();
    state.activeId = null;
    state.stickToBottom = true;
    rememberActiveConversation();
    renderSidebar();
    showWelcome();
    closeSidebar();
    dom.messageInput.focus({ preventScroll: true });
  }

  function selectConversation(id) {
    if (id === state.activeId && !state.busy) {
      closeSidebar();
      return;
    }
    if (state.busy) cancelStream();
    const conversation = getConversation(id);
    if (!conversation) return;
    state.activeId = conversation.id;
    rememberActiveConversation();
    renderSidebar();
    renderConversation(conversation, true);
    closeSidebar();
    if (window.matchMedia("(min-width: 861px)").matches) {
      dom.messageInput.focus({ preventScroll: true });
    }
  }

  function deleteConversation(id) {
    const wasActive = state.activeId === id;
    if (wasActive && state.busy) cancelStream();
    state.conversations = state.conversations.filter((conversation) => conversation.id !== id);
    if (wasActive) {
      state.activeId = null;
      rememberActiveConversation();
      showWelcome();
    }
    persist();
    renderSidebar();
    showToast("已删除这段学习记录");
  }

  /* ───────────────────────── Events & boot ───────────────────────── */

  function bindEvents() {
    dom.composerForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.busy) {
        cancelStream();
        return;
      }
      const text = dom.messageInput.value;
      if (!text.trim()) return;
      dom.messageInput.value = "";
      resizeTextarea();
      sendMessage(text);
      updateComposerState();
    });

    dom.messageInput.addEventListener("input", () => {
      resizeTextarea();
      updateComposerState();
    });

    dom.messageInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      if (!state.busy) dom.composerForm.requestSubmit();
    });

    document.querySelectorAll("[data-prompt]").forEach((button) => {
      button.addEventListener("click", () => {
        const prompt = button.dataset.prompt;
        if (!prompt || state.busy) return;
        closeSidebar();
        sendMessage(prompt);
      });
    });

    dom.conversation.addEventListener("click", handleConversationClick);

    dom.historyList.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const item = target.closest(".history-item");
      if (!item || !item.dataset.id) return;
      const action = target.closest("[data-action]")?.dataset.action;
      if (action === "delete") {
        deleteConversation(item.dataset.id);
      } else if (action === "open") {
        selectConversation(item.dataset.id);
      }
    });

    dom.newChatBtn.addEventListener("click", startNewConversation);
    dom.menuBtn.addEventListener("click", openSidebar);
    dom.sidebarClose.addEventListener("click", () => closeSidebar(true));
    dom.sidebarBackdrop.addEventListener("click", () => closeSidebar(true));

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && dom.sidebar.classList.contains("open")) {
        closeSidebar(true);
      }
    });

    window.addEventListener("resize", () => {
      if (window.innerWidth > 860 && dom.sidebar.classList.contains("open")) {
        closeSidebar();
      }
    });

    dom.chatScroll.addEventListener("scroll", () => {
      const distance = dom.chatScroll.scrollHeight - dom.chatScroll.scrollTop - dom.chatScroll.clientHeight;
      state.stickToBottom = distance < 130;
    });
  }

  function init() {
    bindEvents();
    let restoredActive = null;
    try {
      const rememberedId = window.localStorage.getItem(ACTIVE_KEY);
      restoredActive = rememberedId ? getConversation(rememberedId) : null;
    } catch {
      restoredActive = null;
    }

    renderSidebar();
    if (restoredActive) {
      state.activeId = restoredActive.id;
      renderConversation(restoredActive, true);
    } else {
      state.activeId = null;
      showWelcome();
    }
    resizeTextarea();
    updateComposerState();
    refreshHealth();

    if (window.matchMedia("(min-width: 861px)").matches) {
      dom.messageInput.focus({ preventScroll: true });
    }
  }

  init();
})();
