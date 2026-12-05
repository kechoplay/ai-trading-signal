/*
 * Popup chat hỏi đáp trading — nút 💬 nổi góc phải dưới, bấm mở/đóng popup. Dùng chung cho
 * index.html và chart.html (chart đặt --tc-fab-bottom để nút nằm trên thanh "Nhịp nhỏ" ở mobile).
 *
 * Lịch sử lưu ở SERVER (bảng chat_messages, theo cuộc trò chuyện):
 *  - localStorage 'chatConversationId' = cuộc trò chuyện đang mở; nút "＋ Mới" sinh id mới (tin cũ vẫn giữ).
 *  - Mở popup lần đầu → GET /api/chat/conversations/:id nạp lại tin; nút 🕘 liệt kê cuộc cũ để mở lại / xóa.
 *  - Gửi: POST /api/chat { message, conversation_id, symbol, messages } — `messages` chỉ để server dùng
 *    khi chưa đọc được DB (bảng chưa tạo). localStorage 'chatHistory' là bản đệm khi server lỗi.
 * Gửi kèm x-api-key từ localStorage 'apiKey', như các nút khác của dashboard.
 * Symbol đang xem: window.getChatSymbol() nếu trang định nghĩa, không thì localStorage 'chartSymbol'.
 *
 * Công tắc "📈 Phân tích độc lập" (localStorage 'chatLiveMode'): bật → gửi mode 'live', server lấy nến
 * mới + FACTS của symbol đang xem (trang không có symbol → TRADING_INSTRUMENT) và KHÔNG dùng dữ liệu DB;
 * mỗi câu tốn request provider + nhiều token hơn, trần riêng CHAT_LIVE_MAX_PER_DAY.
 *
 * Ô chọn Model / Effort (localStorage 'chatModel' / 'chatEffort', trống = mặc định của server) gửi kèm từng câu;
 * danh sách model lấy từ GET /api/chat (`models` = CHAT_MODELS) lúc mở popup lần đầu.
 */
(function () {
  'use strict';
  if (window.__tradingChatLoaded) return;
  window.__tradingChatLoaded = true;

  const CACHE_KEY = 'chatHistory';
  const CONV_KEY = 'chatConversationId';
  const LIVE_KEY = 'chatLiveMode';
  const MODEL_KEY = 'chatModel';
  const EFFORT_KEY = 'chatEffort';
  const EFFORTS = ['low', 'medium', 'high', 'max'];
  const MAX_CACHED = 40;
  const SUGGESTIONS = [
    'Tín hiệu vàng mới nhất nói gì? Vì sao?',
    'Lệnh nào đang chờ khớp hoặc đang mở?',
    'Winrate và tổng R 30 ngày qua thế nào?',
    'Giải thích CHoCH có displacement là gì',
  ];
  const LIVE_SUGGESTIONS = [
    'Phân tích lúc này: có setup vào lệnh không?',
    'Bias H4/H1 hiện tại và vùng POI cần canh?',
    'Thanh khoản gần nhất phía trên và dưới ở đâu?',
    'Nếu muốn BUY thì entry/SL/TP hợp lý ở đâu?',
  ];

  const css = `
  .tc-fab{position:fixed;right:20px;bottom:var(--tc-fab-bottom,20px);z-index:1100;width:56px;height:56px;border-radius:50%;border:0;
    background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;font-size:24px;cursor:pointer;
    box-shadow:0 6px 20px rgba(99,102,241,.4);display:flex;align-items:center;justify-content:center;transition:transform .15s}
  .tc-fab:hover{filter:brightness(1.08);transform:scale(1.05)}
  .tc-panel{position:fixed;right:20px;bottom:calc(var(--tc-fab-bottom,20px) + 68px);z-index:1100;width:400px;max-width:calc(100vw - 32px);
    height:600px;max-height:calc(100vh - var(--tc-fab-bottom,20px) - 100px);background:#fff;color:#1a1d23;border:1px solid #e8eaed;
    border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.18);display:none;flex-direction:column;overflow:hidden;
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.5}
  .tc-panel.open{display:flex}
  .tc-head{display:flex;align-items:center;gap:6px;padding:12px 14px;border-bottom:1px solid #e8eaed;
    background:linear-gradient(90deg,#6366f1,#8b5cf6);color:#fff}
  .tc-title{font-weight:600;flex:1;min-width:0}
  .tc-sub{font-size:11px;opacity:.85;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tc-icon{background:rgba(255,255,255,.18);border:0;color:#fff;border-radius:8px;padding:4px 8px;cursor:pointer;font-size:12px;white-space:nowrap}
  .tc-icon:hover{background:rgba(255,255,255,.3)}
  .tc-icon.on{background:#fff;color:#4f46e5}
  .tc-body{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;background:#f7f8fa}
  .tc-msg{max-width:88%;padding:9px 12px;border-radius:12px;word-wrap:break-word;overflow-wrap:anywhere}
  .tc-user{align-self:flex-end;background:#6366f1;color:#fff;border-bottom-right-radius:4px;white-space:pre-wrap}
  .tc-bot{align-self:flex-start;background:#fff;border:1px solid #e8eaed;border-bottom-left-radius:4px}
  .tc-bot p{margin:0 0 6px}.tc-bot p:last-child{margin-bottom:0}
  .tc-bot ul,.tc-bot ol{margin:4px 0 6px 18px;padding:0}
  .tc-bot h4{font-size:14px;margin:6px 0 4px}
  .tc-bot code{background:#f1f2f6;border-radius:4px;padding:0 4px;font-size:12.5px}
  .tc-bot table{border-collapse:collapse;margin:6px 0;font-size:12.5px;display:block;overflow-x:auto}
  .tc-bot th,.tc-bot td{border:1px solid #e8eaed;padding:3px 6px;text-align:left}
  .tc-bot th{background:#f7f8fa}
  .tc-meta{font-size:11px;color:#6b7280;margin-top:4px}
  .tc-err{align-self:stretch;background:#fee2e2;color:#b91c1c;border-radius:10px;padding:8px 10px;font-size:13px}
  .tc-note{align-self:stretch;background:#fef3c7;color:#92400e;border-radius:10px;padding:6px 10px;font-size:12px}
  .tc-typing{align-self:flex-start;color:#6b7280;font-size:13px;font-style:italic}
  .tc-sugs{display:flex;flex-wrap:wrap;gap:6px}
  .tc-sug{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:999px;padding:5px 10px;
    font-size:12.5px;cursor:pointer;text-align:left}
  .tc-sug:hover{background:#e0e7ff}
  .tc-hello{color:#6b7280;font-size:13px}
  .tc-conv{display:flex;align-items:flex-start;gap:8px;background:#fff;border:1px solid #e8eaed;border-radius:10px;
    padding:8px 10px;cursor:pointer;text-align:left;font:inherit;color:inherit;width:100%}
  .tc-conv:hover{border-color:#c7d2fe;background:#f5f7ff}
  .tc-conv.cur{border-color:#6366f1}
  .tc-conv-main{flex:1;min-width:0}
  .tc-conv-title{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tc-conv-meta{font-size:11px;color:#6b7280}
  .tc-del{border:0;background:none;color:#9ca3af;cursor:pointer;font-size:14px;padding:2px 4px;border-radius:6px}
  .tc-del:hover{color:#b91c1c;background:#fee2e2}
  .tc-mode{display:flex;align-items:center;gap:8px;padding:7px 12px;border-top:1px solid #e8eaed;background:#fff;font-size:12.5px;color:#374151;cursor:pointer;user-select:none}
  .tc-mode.on{background:#ecfdf5;color:#065f46}
  .tc-mode input{position:absolute;opacity:0;width:0;height:0}
  .tc-switch{position:relative;flex:none;width:30px;height:17px;border-radius:9px;background:#d1d5db;transition:background .15s}
  .tc-switch::after{content:'';position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:#fff;transition:transform .15s}
  .tc-mode.on .tc-switch{background:#10b981}
  .tc-mode.on .tc-switch::after{transform:translateX(13px)}
  .tc-mode input:focus-visible + .tc-switch{outline:2px solid #6366f1;outline-offset:2px}
  .tc-mode-hint{color:#6b7280;font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  .tc-mode.on .tc-mode-hint{color:#047857}
  .tc-opts{display:flex;align-items:center;gap:10px;padding:6px 12px;border-top:1px solid #f1f2f6;background:#fff;font-size:12px;color:#6b7280}
  .tc-opts label{display:flex;align-items:center;gap:5px;min-width:0}
  .tc-opts label:first-child{flex:1}
  .tc-opts select{border:1px solid #d1d5db;border-radius:7px;padding:3px 6px;font:inherit;font-size:12px;color:#1a1d23;background:#fff;min-width:0;max-width:100%}
  .tc-opts label:first-child select{flex:1}
  .tc-opts select:focus{outline:none;border-color:#6366f1}
  .tc-foot{border-top:1px solid #e8eaed;padding:10px;display:flex;gap:8px;background:#fff}
  .tc-input{flex:1;resize:none;border:1px solid #d1d5db;border-radius:10px;padding:8px 10px;font:inherit;
    min-height:40px;max-height:120px;outline:none}
  .tc-input:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15)}
  .tc-send{border:0;border-radius:10px;background:#6366f1;color:#fff;padding:0 14px;cursor:pointer;font-weight:600}
  .tc-send:disabled{opacity:.5;cursor:default}
  @media (max-width:480px){.tc-panel{right:8px;left:8px;width:auto;max-width:none;height:calc(100dvh - var(--tc-fab-bottom,20px) - 96px)}
    .tc-fab{right:14px}}
  `;

  // ─── State ────────────────────────────────────────────────────────────────
  let conversationId = readLs(CONV_KEY) || newId();
  writeLs(CONV_KEY, conversationId);
  let history = loadCache();          // tin của cuộc trò chuyện đang mở: { role, content, meta? }
  let busy = false;
  let loadedFromServer = false;
  let view = 'chat';                  // 'chat' | 'list'
  let conversations = null;           // danh sách cuộc trò chuyện (view 'list')
  let note = null;                    // dòng nhắc vàng (vd chưa lưu được lên server)
  let liveMode = readLs(LIVE_KEY) === '1'; // công tắc phân tích độc lập
  let chatStatus = null;              // GET /api/chat — danh sách model + effort mặc định

  function readLs(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function writeLs(k, v) { try { localStorage.setItem(k, v); } catch { /* chế độ riêng tư */ } }
  function newId() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch { /* http thường không có */ }
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
  function loadCache() {
    try {
      const raw = JSON.parse(readLs(CACHE_KEY) || '{}');
      // Bản cũ lưu mảng tin trần (không theo cuộc trò chuyện) → bỏ qua.
      if (!raw || raw.conversationId !== conversationId || !Array.isArray(raw.messages)) return [];
      return raw.messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
    } catch { return []; }
  }
  function saveCache() {
    writeLs(CACHE_KEY, JSON.stringify({ conversationId, messages: history.slice(-MAX_CACHED) }));
  }
  function getSymbol() {
    try {
      if (typeof window.getChatSymbol === 'function') return window.getChatSymbol() || null;
      return readLs('chartSymbol') || null;
    } catch { return null; }
  }

  /** fetch kèm x-api-key; 401 → hỏi key một lần rồi thử lại. */
  async function api(url, opts = {}) {
    const call = (key) => fetch(url, {
      ...opts,
      headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'x-api-key': key } : {}) },
    });
    let res = await call(readLs('apiKey') || '');
    if (res.status === 401) {
      const k = window.prompt('Nhập API key của server:');
      if (k != null) { writeLs('apiKey', k.trim()); res = await call(k.trim()); }
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
    return data;
  }

  // ─── DOM ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const panel = el('div', 'tc-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Trợ lý trading');
  panel.innerHTML = `
    <div class="tc-head">
      <div class="tc-title">💬 Trợ lý trading<div class="tc-sub" data-sub></div></div>
      <button class="tc-icon" data-list title="Các cuộc trò chuyện đã lưu">🕘</button>
      <button class="tc-icon" data-new title="Cuộc trò chuyện mới (cuộc cũ vẫn được lưu)">＋ Mới</button>
      <button class="tc-icon" data-close title="Đóng">✕</button>
    </div>
    <div class="tc-body" data-body></div>
    <label class="tc-mode" data-mode title="Bật: mỗi câu hỏi lấy nến mới và Claude tự phân tích, không dùng tín hiệu/thống kê trong hệ thống. Chậm hơn (1–3 phút) và tốn quota hơn.">
      <input type="checkbox" data-live>
      <span class="tc-switch" aria-hidden="true"></span>
      <span style="white-space:nowrap">📈 Phân tích độc lập</span>
      <span class="tc-mode-hint" data-mode-hint></span>
    </label>
    <div class="tc-opts" data-opts>
      <label title="Model trả lời câu hỏi này (danh sách: CHAT_MODELS trên server)">Model <select data-model></select></label>
      <label title="Độ sâu suy luận — cao hơn thì chậm hơn và tốn token hơn">Effort <select data-effort></select></label>
    </div>
    <form class="tc-foot" data-form>
      <textarea class="tc-input" data-input rows="1" placeholder="Nhập câu hỏi… (Enter để gửi)" title="Enter gửi · Shift+Enter xuống dòng"></textarea>
      <button class="tc-send" data-send type="submit">Gửi</button>
    </form>`;
  const fab = el('button', 'tc-fab', '💬');
  fab.title = 'Hỏi đáp trading';
  fab.setAttribute('aria-label', 'Mở khung hỏi đáp trading');
  document.body.appendChild(panel);
  document.body.appendChild(fab);

  const body = panel.querySelector('[data-body]');
  const input = panel.querySelector('[data-input]');
  const sendBtn = panel.querySelector('[data-send]');
  const sub = panel.querySelector('[data-sub]');
  const listBtn = panel.querySelector('[data-list]');
  const modeRow = panel.querySelector('[data-mode]');
  const liveBox = panel.querySelector('[data-live]');
  const modeHint = panel.querySelector('[data-mode-hint]');
  const modelSel = panel.querySelector('[data-model]');
  const effortSel = panel.querySelector('[data-effort]');
  modelSel.addEventListener('change', () => writeLs(MODEL_KEY, modelSel.value));
  effortSel.addEventListener('change', () => writeLs(EFFORT_KEY, effortSel.value));
  fillOptions();
  liveBox.checked = liveMode;
  liveBox.addEventListener('change', () => {
    liveMode = liveBox.checked;
    writeLs(LIVE_KEY, liveMode ? '1' : '0');
    updateSub();
    fillOptions();
    render();
    input.focus();
  });

  fab.addEventListener('click', () => toggle());
  panel.querySelector('[data-close]').addEventListener('click', () => toggle(false));
  panel.querySelector('[data-new]').addEventListener('click', () => {
    if (busy) return;
    conversationId = newId();
    writeLs(CONV_KEY, conversationId);
    history = [];
    loadedFromServer = true; // cuộc mới — không có gì để nạp
    note = null;
    saveCache();
    view = 'chat';
    render();
    input.focus();
  });
  listBtn.addEventListener('click', () => {
    if (busy) return;
    if (view === 'list') { view = 'chat'; render(); return; }
    view = 'list';
    conversations = null;
    render();
    loadConversations();
  });
  panel.querySelector('[data-form]').addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  input.addEventListener('input', autoGrow);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel.classList.contains('open')) toggle(false);
  });

  function toggle(force) {
    const open = force ?? !panel.classList.contains('open');
    panel.classList.toggle('open', open);
    fab.textContent = open ? '✕' : '💬';
    if (open) {
      updateSub();
      render();
      if (!loadedFromServer) loadConversation(conversationId);
      if (!chatStatus) loadStatus();
      setTimeout(() => input.focus(), 0);
    }
  }

  function updateSub() {
    const sym = getSymbol();
    modeRow.classList.toggle('on', liveMode);
    modeHint.textContent = liveMode
      ? `· lấy nến mới ${sym || 'symbol mặc định'}, không dùng dữ liệu hệ thống`
      : '· đang hỏi đáp từ dữ liệu hệ thống';
    input.placeholder = liveMode
      ? `Hỏi về ${sym || 'symbol mặc định'} — lấy nến mới (1–3 phút)…`
      : 'Nhập câu hỏi… (Enter để gửi)';
    if (liveMode) sub.textContent = `Phân tích độc lập · ${sym || 'symbol mặc định'} · nến mới mỗi câu`;
    else sub.textContent = sym ? `Đang xem ${sym} · hỏi về tín hiệu, lệnh, thống kê` : 'Hỏi về tín hiệu, lệnh, thống kê, ICT/SMC';
  }

  // Trang gọi khi đổi symbol (chart.html).
  window.tradingChat = { refresh() { updateSub(); }, open() { toggle(true); } };

  // ─── Chọn model / effort ──────────────────────────────────────────────────
  async function loadStatus() {
    try {
      chatStatus = await api('/api/chat');
      fillOptions();
    } catch { /* giữ ô "Mặc định" — server vẫn dùng cấu hình của nó */ }
  }

  /** Đổ lại 2 ô chọn: "Mặc định (…)" + danh sách; giữ lựa chọn đã lưu nếu còn hợp lệ. */
  function fillOptions() {
    const st = chatStatus || {};
    const models = Array.isArray(st.models) ? st.models : [];
    const savedModel = readLs(MODEL_KEY) || '';
    modelSel.innerHTML = '';
    modelSel.appendChild(option('', st.model ? `Mặc định (${st.model})` : 'Mặc định'));
    for (const m of models) modelSel.appendChild(option(m, m));
    // Model đã lưu không còn trong danh sách (đổi CHAT_MODELS) → về mặc định; chưa tải danh sách thì giữ.
    modelSel.value = !savedModel || (chatStatus && !models.includes(savedModel)) ? '' : savedModel;
    if (savedModel && modelSel.value !== savedModel) {
      if (chatStatus) writeLs(MODEL_KEY, '');
      else { modelSel.appendChild(option(savedModel, savedModel)); modelSel.value = savedModel; }
    }

    const defEffort = liveMode ? st.live_effort : st.effort;
    const savedEffort = readLs(EFFORT_KEY) || '';
    effortSel.innerHTML = '';
    effortSel.appendChild(option('', defEffort ? `Mặc định (${defEffort})` : 'Mặc định'));
    for (const e of EFFORTS) effortSel.appendChild(option(e, e));
    effortSel.value = EFFORTS.includes(savedEffort) ? savedEffort : '';
  }

  function option(value, label) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    return o;
  }

  // ─── Lịch sử trên server ──────────────────────────────────────────────────
  function metaOf(m) {
    if (m.role !== 'assistant' || m.duration_ms == null) return undefined;
    const secs = Math.round(m.duration_ms / 100) / 10;
    const inTok = (m.input_tokens || 0) + (m.cache_read_tokens || 0) + (m.cache_write_tokens || 0);
    const tok = m.output_tokens != null ? ` · ${fmtNum(inTok)} in / ${fmtNum(m.output_tokens)} out` : '';
    return `${fmtTime(m.created_at)} · ${secs}s${tok}`;
  }

  async function loadConversation(id) {
    try {
      const data = await api(`/api/chat/conversations/${encodeURIComponent(id)}`);
      if (id !== conversationId || busy) return; // đã chuyển cuộc / đang gửi trong lúc chờ
      loadedFromServer = true;
      // Server chưa có tin nào (cuộc mới, hoặc tin trước đây chỉ nằm ở trình duyệt) → giữ bản đệm.
      if (Array.isArray(data.messages) && data.messages.length) {
        history = data.messages.map((m) => ({ role: m.role, content: m.content, meta: metaOf(m) }));
        saveCache();
      }
      note = null;
    } catch (e) {
      note = `Chưa tải được lịch sử từ server (${e.message}) — đang hiện bản lưu trên trình duyệt.`;
    }
    if (view === 'chat') render();
  }

  async function loadConversations() {
    try {
      conversations = await api('/api/chat/conversations?limit=50');
    } catch (e) {
      conversations = { error: e.message };
    }
    if (view === 'list') render();
  }

  function openConversation(id) {
    conversationId = id;
    writeLs(CONV_KEY, id);
    history = [];
    loadedFromServer = false;
    note = null;
    view = 'chat';
    render();
    loadConversation(id);
  }

  async function deleteConversation(c) {
    if (!window.confirm(`Xóa vĩnh viễn cuộc trò chuyện "${c.title}" (${c.messages} tin)? Không khôi phục được.`)) return;
    try {
      await api(`/api/chat/conversations/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      if (c.id === conversationId) {
        conversationId = newId();
        writeLs(CONV_KEY, conversationId);
        history = [];
        loadedFromServer = true;
        saveCache();
      }
      conversations = Array.isArray(conversations) ? conversations.filter((x) => x.id !== c.id) : conversations;
    } catch (e) {
      window.alert('Xóa thất bại: ' + e.message);
    }
    render();
  }

  // ─── Render ───────────────────────────────────────────────────────────────
  function render(pendingError) {
    listBtn.classList.toggle('on', view === 'list');
    panel.querySelector('[data-form]').style.display = view === 'list' ? 'none' : '';
    modeRow.style.display = view === 'list' ? 'none' : '';
    panel.querySelector('[data-opts]').style.display = view === 'list' ? 'none' : '';
    body.innerHTML = '';
    if (view === 'list') { renderList(); return; }

    if (history.length === 0) {
      body.appendChild(el('div', 'tc-hello', liveMode
        ? 'Chế độ phân tích độc lập: mỗi câu hỏi lấy nến D/H4/H1/M15 mới và Claude tự phân tích, không dựa vào tín hiệu hay thống kê cũ của hệ thống. Hỏi về tin tức / vĩ mô / tổng quan thì Claude tự tìm trên web và ghi nguồn. Ý tưởng lệnh ở đây không được lưu thành tín hiệu, không gửi Telegram. Mỗi câu mất 1–3 phút.'
        : 'Trợ lý đọc tín hiệu, kế hoạch ngày, lệnh đang chạy và thống kê của hệ thống để trả lời. Muốn Claude tự phân tích nến mới thì bật 📈 Phân tích độc lập bên dưới. Lịch sử chat được lưu trên server (🕘 để xem lại).'));
      const sugs = el('div', 'tc-sugs');
      for (const q of (liveMode ? LIVE_SUGGESTIONS : SUGGESTIONS)) {
        const b = el('button', 'tc-sug', q);
        b.type = 'button';
        b.addEventListener('click', () => send(q));
        sugs.appendChild(b);
      }
      body.appendChild(sugs);
    }
    for (const m of history) {
      const node = el('div', `tc-msg ${m.role === 'user' ? 'tc-user' : 'tc-bot'}`);
      if (m.role === 'user') node.textContent = m.content;
      else {
        node.innerHTML = renderMarkdown(m.content);
        if (m.meta) node.appendChild(el('div', 'tc-meta', m.meta));
      }
      body.appendChild(node);
    }
    if (busy) body.appendChild(el('div', 'tc-typing', busy === 'live' ? 'Đang lấy nến mới và phân tích… (1–3 phút)' : 'Đang trả lời…'));
    if (note) body.appendChild(el('div', 'tc-note', note));
    if (pendingError) body.appendChild(el('div', 'tc-err', pendingError));
    body.scrollTop = body.scrollHeight;
  }

  function renderList() {
    body.appendChild(el('div', 'tc-hello', 'Các cuộc trò chuyện đã lưu — bấm để mở lại và hỏi tiếp.'));
    if (conversations == null) { body.appendChild(el('div', 'tc-typing', 'Đang tải…')); return; }
    if (!Array.isArray(conversations)) { body.appendChild(el('div', 'tc-err', conversations.error)); return; }
    if (conversations.length === 0) { body.appendChild(el('div', 'tc-typing', 'Chưa có cuộc trò chuyện nào được lưu.')); return; }
    for (const c of conversations) {
      const row = el('button', 'tc-conv' + (c.id === conversationId ? ' cur' : ''));
      row.type = 'button';
      const main = el('div', 'tc-conv-main');
      main.appendChild(el('div', 'tc-conv-title', c.title));
      main.appendChild(el('div', 'tc-conv-meta',
        `${fmtTime(c.updated_at)} · ${c.messages} tin${c.symbol ? ' · ' + c.symbol : ''}${c.id === conversationId ? ' · đang mở' : ''}`));
      const del = el('span', 'tc-del', '🗑');
      del.title = 'Xóa cuộc trò chuyện này';
      del.setAttribute('role', 'button');
      del.addEventListener('click', (e) => { e.stopPropagation(); deleteConversation(c); });
      row.appendChild(main);
      row.appendChild(del);
      row.addEventListener('click', () => openConversation(c.id));
      body.appendChild(row);
    }
  }

  // ─── Gửi câu hỏi ─────────────────────────────────────────────────────────
  async function send(text) {
    const q = (text || '').trim();
    if (!q || busy) return;
    const live = liveMode;
    busy = live ? 'live' : true;
    sendBtn.disabled = true;
    liveBox.disabled = true;
    modelSel.disabled = true;
    effortSel.disabled = true;
    input.value = '';
    autoGrow();
    const prior = history.map((m) => ({ role: m.role, content: m.content }));
    history.push({ role: 'user', content: q });
    saveCache();
    render();

    let error = null;
    try {
      const data = await api('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: q, conversation_id: conversationId, symbol: getSymbol(), messages: prior,
          mode: live ? 'live' : 'db',
          ...(modelSel.value ? { model: modelSel.value } : {}),
          ...(effortSel.value ? { effort: effortSel.value } : {}),
        }),
      });
      if (!data.ok) throw new Error(data.error || 'Chat thất bại');
      const secs = Math.round((data.duration_ms || 0) / 100) / 10;
      const tok = data.usage ? ` · ${fmtNum(data.usage.total_input_tokens)} in / ${fmtNum(data.usage.output_tokens)} out` : '';
      const mk = data.market;
      const src = mk ? `📈 ${mk.symbol}${mk.price != null ? ' giá ' + mk.price : ''} · ` : '';
      const used = data.model ? `${data.model}${data.effort ? ' · ' + data.effort : ''} · ` : '';
      history.push({ role: 'assistant', content: data.reply, meta: `${src}${used}${fmtTime(new Date())} · ${secs}s${tok}` });
      note = data.saved === false ? 'Câu trả lời này chưa lưu được lên server — chỉ còn trên trình duyệt này.' : null;
      saveCache();
    } catch (e) {
      // Bỏ câu hỏi lỗi khỏi lịch sử để lần gửi lại không bị lặp, trả lại ô nhập.
      history.pop();
      saveCache();
      input.value = q;
      error = e && e.message ? e.message : String(e);
    } finally {
      busy = false;
      sendBtn.disabled = false;
      liveBox.disabled = false;
      modelSel.disabled = false;
      effortSel.disabled = false;
      render(error);
      input.focus();
    }
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  function fmtTime(v) {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d)) return '';
    return d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function fmtNum(n) { return n == null ? '—' : Number(n).toLocaleString('vi-VN'); }
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[\s(])_([^_\s][^_]*)_(?=$|[\s.,;:!?)])/g, '$1<em>$2</em>');
  }

  /** Markdown tối giản: tiêu đề, danh sách, bảng, đoạn văn. Mọi text đều được escape trước. */
  function renderMarkdown(md) {
    const lines = String(md).replace(/\r/g, '').split('\n');
    const out = [];
    let list = null; // 'ul' | 'ol'
    let para = [];
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t) { flushPara(); closeList(); continue; }

      // Bảng: dòng có | và dòng sau là |---|
      if (t.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
        flushPara(); closeList();
        const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
        let html = '<table><thead><tr>' + cells(t).map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          html += '<tr>' + cells(lines[i]).map((c) => `<td>${c}</td>`).join('') + '</tr>';
          i++;
        }
        i--;
        out.push(html + '</tbody></table>');
        continue;
      }
      const h = t.match(/^#{1,6}\s+(.*)$/);
      if (h) { flushPara(); closeList(); out.push(`<h4>${inline(h[1])}</h4>`); continue; }
      const ul = t.match(/^[-*•]\s+(.*)$/);
      const ol = t.match(/^\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        flushPara();
        const kind = ul ? 'ul' : 'ol';
        if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
        out.push(`<li>${inline((ul || ol)[1])}</li>`);
        continue;
      }
      if (/^-{3,}$/.test(t)) { flushPara(); closeList(); continue; }
      closeList();
      para.push(t);
    }
    flushPara(); closeList();
    return out.join('');
  }
})();
