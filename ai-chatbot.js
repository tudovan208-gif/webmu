/**
 * RED DEVILS STORE (webMU) — AI SUPPORT CHATBOT ENGINE
 * Connects to FastAPI RAG + Gemini backend (/api/chat) with seamless local fallback.
 */
(function () {
  'use strict';

  const isLocalOtherPort =
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port !== '' &&
    window.location.port !== '8000';
  const API_BASE = isLocalOtherPort ? 'http://127.0.0.1:8000' : '';

  const chatState = {
    isOpen: false,
    isLoading: false,
    history: [],
    backendOnline: false,
    engineLabel: 'Đang kiểm tra kết nối AI...'
  };

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBotMarkdown(text) {
    const safe = escapeHtml(text || '');
    return safe
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
  }

  function buildOfflineReply(query) {
    const q = (query || '').toLowerCase();
    const products = Array.isArray(window.MU_PRODUCTS) ? window.MU_PRODUCTS : [];

    // Height/weight quick check
    const hMatch = q.match(/1\s*m\s*(\d{2})/) || q.match(/(1[5-9]\d)\s*cm/);
    const wMatch = q.match(/(\d{2,3})\s*kg/);
    if (hMatch || wMatch) {
      const h = hMatch ? (hMatch[1].length === 2 ? 100 + parseInt(hMatch[1], 10) : parseInt(hMatch[1], 10)) : 170;
      const w = wMatch ? parseInt(wMatch[1], 10) : 65;
      let size = 'M';
      if (h >= 185 || w >= 88) size = 'XXL';
      else if (h >= 178 || w >= 78) size = 'XL';
      else if (h >= 172 || w >= 68) size = 'L';
      else if (h >= 165 || w >= 58) size = 'M';
      else size = 'S';
      return {
        reply: `Dựa trên số đo của bạn (cao ~${h}cm, nặng ~${w}kg), size phù hợp nhất là **${size}**. Nếu chọn bản Cầu Thủ (Player Heat.Rdy form ôm), bạn có thể cân nhắc tăng 1 size để mặc thoải mái hơn.`,
        actions: [{ type: 'open_size_guide', label: 'Mở Bảng Tính Size Tự Động' }],
        sources: ['Hướng dẫn chọn size áo đấu chuẩn']
      };
    }

    if (q.includes('voucher') || q.includes('giam gia') || q.includes('khuyen mai') || q.includes('quiz') || q.includes('penalty')) {
      return {
        reply:
          'Hiện tại Red Devils Store có mã **GLORYMU** (giảm 40%) và **MUFC50K** (Freeship toàn quốc). Ngoài ra tại trang **Thanh Toán** có 2 Mini-Game: Trắc nghiệm 10 câu (đúng 7/10 giảm 70%, 8–9/10 tặng Thẻ Fan Cứng MU + giảm 85%, 10/10 mua FREE 100% áo đấu) và Sút Penalty 2008 cùng Ronaldo (vào ≥ 5/10 quả nhận mã MOSCOW08)!',
        actions: [{ type: 'navigate', target: 'checkout', label: 'Đến Trang Thanh Toán & Săn Voucher' }],
        sources: ['Mã giảm giá Voucher & 2 Mini-Game']
      };
    }

    if (q.includes('thu ao') || q.includes('camera') || q.includes('try') || q.includes('mac thu')) {
      return {
        reply:
          'Bạn có thể bấm nút **Thử Áo AI** ngay trên từng chiếc áo trong Bộ Sưu Tập hoặc trang Chi Tiết Sản Phẩm. Phòng Thử Áo hỗ trợ cả **AR Camera 30 FPS miễn phí** lẫn **AI Mặc Áo Thật chân thực** (kèm tải ảnh nếu không có webcam).',
        actions: [{ type: 'open_tryon', product_id: 'mu-home-24', label: 'Mở Phòng Thử Áo AI Ngay' }],
        sources: ['Hướng dẫn chức năng Thử Áo AI']
      };
    }

    if (q.includes('doi tra') || q.includes('bao hanh') || q.includes('hotline') || q.includes('ho tro') || q.includes('ship')) {
      return {
        reply:
          'Cửa hàng miễn phí vận chuyển đơn từ **799.000đ**, hỗ trợ **đổi size tận nhà trong 7 ngày** và **bảo hành in tên số 1 năm**. Hotline hỗ trợ: **1900.6846** (08:00–22:00) hoặc Email **hotro@reddevils.vn**.',
        actions: [{ type: 'navigate', target: 'support', label: 'Mở Trung Tâm Hỗ Trợ' }],
        sources: ['Chính sách đổi trả, bảo hành & Hỗ trợ']
      };
    }

    // Search products locally
    const matched = products.find(
      (p) =>
        q.includes('san nha') && p.id === 'mu-home-24' ||
        q.includes('san khach') && p.id === 'mu-away-24' ||
        (q.includes('thu ba') || q.includes('third') || q.includes('trefoil')) && p.id === 'mu-third-24' ||
        (q.includes('1999') || q.includes('sharp') || q.includes('an ba')) && p.id === 'mu-retro-1999' ||
        (q.includes('2008') || q.includes('ronaldo') || q.includes('moscow') || q.includes('aig')) && p.id === 'mu-retro-2008' ||
        (q.includes('onana') || q.includes('thu mon')) && p.id === 'mu-gk-24' ||
        (q.includes('khoac') || q.includes('anthem')) && p.id === 'mu-anthem-jacket' ||
        (q.includes('pre-match') || q.includes('tap luyen')) && p.id === 'mu-prematch'
    );

    if (matched) {
      const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n) + 'đ';
      return {
        reply: `**${matched.name}** hiện có giá bản Cầu Thủ **${fmt(matched.playerPrice)}**, bản Cổ Động Viên **${fmt(matched.fanPrice)}** (miễn phí in tên số chuẩn giải đấu). ${matched.description}`,
        actions: [
          { type: 'open_product', product_id: matched.id, label: 'Xem Chi Tiết Áo' },
          { type: 'open_tryon', product_id: matched.id, label: 'Thử Áo AI Bằng Camera' }
        ],
        sources: [matched.name]
      };
    }

    return {
      reply:
        'Xin chào CĐV Quỷ Đỏ! Mình có thể tư vấn giá 8 mẫu áo đấu MU 2024/25 & Retro, tính size theo chiều cao/cân nặng, hướng dẫn săn voucher 40%–100% và mở Phòng Thử Áo AI. Bạn cần mình giúp mục nào?',
      actions: [
        { type: 'open_tryon', product_id: 'mu-home-24', label: 'Thử Áo Sân Nhà Bằng Camera' },
        { type: 'navigate', target: 'checkout', label: 'Săn Voucher 70%–100%' }
      ],
      sources: ['Red Devils Store Local Knowledge']
    };
  }

  async function checkBackendHealth() {
    const statusDot = document.getElementById('muChatStatusDot');
    const engineBadge = document.getElementById('muChatEngineBadge');
    try {
      const resp = await fetch(`${API_BASE}/api/health`, { method: 'GET' });
      if (!resp.ok) throw new Error('Health failed');
      const data = await resp.json();
      chatState.backendOnline = true;
      window.MU_AI_HEALTH = data;
      if (data.gemini_configured) {
        chatState.engineLabel = `Gemini (${data.gemini_model}) + RAG`;
        if (statusDot) statusDot.className = 'chat-status-dot online';
      } else {
        chatState.engineLabel = 'RAG Cục Bộ (Chưa nhập GEMINI_API_KEY)';
        if (statusDot) statusDot.className = 'chat-status-dot standby';
      }
    } catch (_) {
      chatState.backendOnline = false;
      chatState.engineLabel = 'Chế Độ Dự Phòng (Chưa bật Backend)';
      if (statusDot) statusDot.className = 'chat-status-dot standby';
    }
    if (engineBadge) engineBadge.textContent = chatState.engineLabel;
  }

  function appendMessage(role, htmlOrText, options = {}) {
    const feed = document.getElementById('muChatMessages');
    if (!feed) return null;

    const wrap = document.createElement('div');
    wrap.className = `mu-chat-msg ${role === 'user' ? 'is-user' : 'is-bot'}`;

    const bubble = document.createElement('div');
    bubble.className = 'mu-chat-bubble';
    bubble.innerHTML = role === 'user' ? escapeHtml(htmlOrText) : formatBotMarkdown(htmlOrText);
    wrap.appendChild(bubble);

    if (role !== 'user' && Array.isArray(options.actions) && options.actions.length > 0) {
      const actionsRow = document.createElement('div');
      actionsRow.className = 'mu-chat-actions-row';
      options.actions.forEach((act) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mu-chat-action-chip';
        const icon =
          act.type === 'open_tryon'
            ? 'fa-camera'
            : act.type === 'open_product'
            ? 'fa-shirt'
            : act.type === 'open_size_guide'
            ? 'fa-ruler'
            : 'fa-arrow-right';
        btn.innerHTML = `<i class="fa-solid ${icon}"></i> ${escapeHtml(act.label)}`;
        btn.addEventListener('click', () => executeChatAction(act));
        actionsRow.appendChild(btn);
      });
      wrap.appendChild(actionsRow);
    }

    if (role !== 'user' && Array.isArray(options.sources) && options.sources.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'mu-chat-rag-meta';
      const engineTag = options.engine ? `${options.engine} · ` : '';
      meta.textContent = `Nguồn RAG: ${engineTag}${options.sources.slice(0, 2).join(', ')}`;
      wrap.appendChild(meta);
    }

    feed.appendChild(wrap);
    feed.scrollTop = feed.scrollHeight;
    return wrap;
  }

  function executeChatAction(act) {
    if (!act) return;
    if (act.type === 'open_tryon' && typeof window.openVirtualTryOn === 'function') {
      toggleChatPanel(false);
      window.openVirtualTryOn(act.product_id || 'mu-home-24');
    } else if (act.type === 'open_product' && window.MUStoreBridge) {
      toggleChatPanel(false);
      window.MUStoreBridge.navigateTo('product-detail', { id: act.product_id });
    } else if (act.type === 'open_size_guide') {
      const sizeModal = document.getElementById('sizeGuideModal');
      if (sizeModal) sizeModal.classList.add('active');
    } else if (act.type === 'navigate' && window.MUStoreBridge) {
      toggleChatPanel(false);
      window.MUStoreBridge.navigateTo(act.target || 'home');
    }
  }

  async function sendChatMessage(rawText) {
    const text = (rawText || '').trim();
    if (!text || chatState.isLoading) return;

    const input = document.getElementById('muChatInput');
    const sendBtn = document.getElementById('muChatSendBtn');
    if (input) input.value = '';

    appendMessage('user', text);
    chatState.history.push({ role: 'user', content: text });
    chatState.isLoading = true;
    if (sendBtn) sendBtn.disabled = true;

    const typingEl = appendMessage('bot', 'Đang tra cứu dữ liệu cửa hàng & phân tích câu hỏi...');
    if (typingEl) typingEl.classList.add('is-typing');

    try {
      const bridgeState = window.MUStoreBridge ? window.MUStoreBridge.getState() : {};
      const resp = await fetch(`${API_BASE}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: chatState.history.slice(-8),
          current_view: bridgeState.currentView || 'home',
          active_product_id: bridgeState.activeProductDetailId || null
        })
      });

      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (typingEl) typingEl.remove();

      appendMessage('bot', data.reply, {
        actions: data.actions || [],
        sources: data.retrieved_sources || [],
        engine: data.engine || 'Gemini + RAG'
      });
      chatState.history.push({ role: 'assistant', content: data.reply });
    } catch (_) {
      if (typingEl) typingEl.remove();
      const offline = buildOfflineReply(text);
      appendMessage('bot', offline.reply, {
        actions: offline.actions,
        sources: offline.sources,
        engine: 'Offline Fallback'
      });
      chatState.history.push({ role: 'assistant', content: offline.reply });
    } finally {
      chatState.isLoading = false;
      if (sendBtn) sendBtn.disabled = false;
      if (input) input.focus();
    }
  }

  function toggleChatPanel(forceState) {
    const panel = document.getElementById('muChatbotPanel');
    const fab = document.getElementById('muChatbotFab');
    if (!panel) return;
    const next = typeof forceState === 'boolean' ? forceState : !chatState.isOpen;
    chatState.isOpen = next;
    panel.classList.toggle('open', next);
    if (fab) fab.setAttribute('aria-expanded', String(next));
    if (next) {
      checkBackendHealth();
      const input = document.getElementById('muChatInput');
      if (input) setTimeout(() => input.focus(), 120);
    }
  }

  function resetChatConversation() {
    const feed = document.getElementById('muChatMessages');
    if (feed) feed.innerHTML = '';
    chatState.history = [];
    appendMessage(
      'bot',
      'Chào bạn! Mình là **Trợ Lý AI Red Devils Store**. Bạn có thể hỏi mình về giá 8 mẫu áo đấu MU, nhờ tư vấn size theo chiều cao/cân nặng, cách săn voucher 70%–100%, hoặc thử áo bằng Camera AI.',
      {
        actions: [
          { type: 'open_tryon', product_id: 'mu-home-24', label: 'Thử Áo AI Bằng Camera' },
          { type: 'open_size_guide', label: 'Bảng Tính Size Chuẩn' }
        ]
      }
    );
  }

  function initMuChatbot() {
    const fab = document.getElementById('muChatbotFab');
    const closeBtn = document.getElementById('muChatCloseBtn');
    const resetBtn = document.getElementById('muChatResetBtn');
    const form = document.getElementById('muChatForm');
    const input = document.getElementById('muChatInput');
    const supportTrigger = document.getElementById('btnSupportOpenAiChat');

    if (!fab) return;

    fab.addEventListener('click', () => toggleChatPanel());
    if (closeBtn) closeBtn.addEventListener('click', () => toggleChatPanel(false));
    if (resetBtn) resetBtn.addEventListener('click', resetChatConversation);
    if (supportTrigger) supportTrigger.addEventListener('click', () => toggleChatPanel(true));

    if (form && input) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        sendChatMessage(input.value);
      });
    }

    document.querySelectorAll('.mu-chat-suggest-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.getAttribute('data-prompt');
        if (prompt) sendChatMessage(prompt);
      });
    });

    resetChatConversation();
    checkBackendHealth();

    window.openMuAiChat = (prefillPrompt) => {
      toggleChatPanel(true);
      if (prefillPrompt) sendChatMessage(prefillPrompt);
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMuChatbot);
  } else {
    initMuChatbot();
  }
})();
