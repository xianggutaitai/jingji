/* ══════════════ 无念 · 移动端原生级触控与键盘防遮挡增强 (mobile-ux.js) ══════════════
 * 1. iOS / Android 软键盘与 iOS 26 悬浮配件栏（^ v ✓）智能避让：
 *    实时追踪 visualViewport 高度，自动收起底部导航栏并预留安全底距，防止遮挡编辑器与光标。
 * 2. 速记流顶部「下拉刷新云同步」（Pull-to-Refresh）。
 * 3. 轻量底部 Toast 反馈提示。
 */
'use strict';

window.JingJiToast = (() => {
  let el = null;
  let timer = null;
  function show(msg, ms = 2200) {
    if (!el) {
      el = document.createElement('div');
      el.className = 'jj-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('is-show');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.remove('is-show'), ms);
  }
  return { show };
})();

(() => {
  // 1. iOS 软键盘 & 悬浮输入配件栏 (^ v ✓) 防遮挡引擎
  function initMobileKeyboardGuard() {
    const vv = window.visualViewport;
    const root = document.documentElement;
    let focusScrollTimer = null;

    function isEditableTarget(el) {
      return !!(el && el.closest && el.closest('.jje-rich, .jje-source, textarea, input'));
    }

    function syncViewportMetrics() {
      if (window.innerWidth > 860) {
        root.classList.remove('is-kb-open');
        root.style.removeProperty('--vvh');
        root.style.removeProperty('--kb-safe-pad');
        return;
      }
      const vvh = vv ? vv.height : window.innerHeight;
      const kbDelta = Math.max(0, window.innerHeight - vvh);
      const activeEd = isEditableTarget(document.activeElement);
      const kbOpen = kbDelta > 105 && activeEd;

      root.style.setProperty('--vvh', `${Math.round(vvh)}px`);
      if (kbOpen) {
        root.classList.add('is-kb-open');
        // 额外预留 82px 给 iOS 26 悬浮液态玻璃配件栏 (^ v ✓)
        root.style.setProperty('--kb-safe-pad', `${Math.round(kbDelta + 82)}px`);
        if (vv && vv.offsetTop > 0) {
          window.scrollTo(0, 0);
        }
      } else {
        root.classList.remove('is-kb-open');
        root.style.removeProperty('--kb-safe-pad');
      }
    }

    function scrollActiveEditorIntoSafeZone(targetEl) {
      if (window.innerWidth > 860 || !targetEl) return;
      const ws = document.getElementById('streamWorkspace');
      const hostCard = targetEl.closest('.composer-card, .memo-card');
      if (!ws || !hostCard) return;
      const wsRect = ws.getBoundingClientRect();
      const cardRect = hostCard.getBoundingClientRect();
      // 让正在编辑的卡片顶部稳稳对齐在灵动岛安全区下方约 10px 处，远离底部键盘与配件栏
      const desiredTop = wsRect.top + 10;
      if (Math.abs(cardRect.top - desiredTop) > 18) {
        ws.scrollBy({ top: cardRect.top - desiredTop, behavior: 'smooth' });
      }
    }

    // 编辑正文时临时移除背景搜索框的 Tab 焦点序列，减少 iOS 弹出上下切换箭头栏的干扰
    function toggleBackgroundInputsTabIndex(disable) {
      if (window.innerWidth > 860) return;
      for (const id of ['globalSearchInput', 'tagFilterInput']) {
        const inp = document.getElementById(id);
        if (!inp || inp === document.activeElement) continue;
        if (disable) inp.setAttribute('tabindex', '-1');
        else inp.removeAttribute('tabindex');
      }
    }

    if (vv) {
      vv.addEventListener('resize', syncViewportMetrics, { passive: true });
      vv.addEventListener('scroll', syncViewportMetrics, { passive: true });
    }
    window.addEventListener('resize', syncViewportMetrics, { passive: true });

    document.addEventListener('focusin', e => {
      if (e.target?.closest?.('.jje-rich, .jje-source')) {
        toggleBackgroundInputsTabIndex(true);
        clearTimeout(focusScrollTimer);
        focusScrollTimer = setTimeout(() => {
          syncViewportMetrics();
          scrollActiveEditorIntoSafeZone(e.target);
        }, 220);
      }
    });

    document.addEventListener('focusout', () => {
      toggleBackgroundInputsTabIndex(false);
      setTimeout(syncViewportMetrics, 120);
    });
  }

  // 2. 下拉动作：漫步模式下为「下拉再次漫步」，常规模式下为「下拉同步云端」
  function attachPullToRefresh(scrollEl) {
    if (!scrollEl) return;
    const ind = document.createElement('div');
    ind.className = 'ptr-indicator';
    ind.innerHTML = '<span>↓ 下拉同步云端笔记</span>';
    scrollEl.prepend(ind);

    let startY = 0;
    let pulling = false;
    let armed = false;
    let wheelOverscroll = 0;
    let wheelResetTimer = null;

    const isReview = () => !!window.JingJiApp?.isReviewMode?.();
    const idleLabel = () => isReview() ? '↓ 下拉换一批漫步笔记' : '↓ 下拉同步云端笔记';
    const armedLabel = () => isReview() ? '↑ 松手再遇八则笔记' : '↑ 松手立即双向同步';

    const startPull = (clientY, target) => {
      if (scrollEl.scrollTop > 2) { pulling = false; return; }
      if (target?.closest?.('.jje-rich, .jje-source, textarea, input, button, a')) { pulling = false; return; }
      startY = clientY;
      pulling = true;
      armed = false;
    };

    const movePull = clientY => {
      if (!pulling) return;
      const dy = clientY - startY;
      if (dy <= 12) {
        ind.style.height = '0px';
        ind.style.opacity = '0';
        armed = false;
        return;
      }
      const h = Math.min(62, Math.round((dy - 12) * 0.45));
      ind.style.height = h + 'px';
      ind.style.opacity = String(Math.min(1, h / 46));
      if (h >= 46) {
        armed = true;
        ind.firstElementChild.textContent = armedLabel();
      } else {
        armed = false;
        ind.firstElementChild.textContent = idleLabel();
      }
    };

    const finishPull = async () => {
      if (!pulling) return;
      pulling = false;
      if (armed) {
        if (isReview()) {
          ind.style.height = '0px';
          ind.style.opacity = '0';
          armed = false;
          window.JingJiApp?.reshuffleReview?.();
          window.JingJiToast.show('✓ 已换一批漫步笔记', 1500);
          return;
        }
        if (window.JingJiCloud?.syncNow) {
          ind.style.height = '44px';
          ind.style.opacity = '1';
          ind.firstElementChild.textContent = '↻ 正在与云端同步…';
          try {
            const r = await window.JingJiCloud.syncNow();
            if (r && r.ok) {
              await window.JingJiApp?.reloadDataSilently?.();
              window.JingJiToast.show('✓ 已与云端保持最新');
            } else {
              window.JingJiToast.show(r?.reason || r?.error || '尚未绑定云盘');
            }
          } catch (err) {
            window.JingJiToast.show('同步提示：' + (err.message || err));
          }
        }
      }
      ind.style.height = '0px';
      ind.style.opacity = '0';
      armed = false;
    };

    scrollEl.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) { pulling = false; return; }
      startPull(e.touches[0].clientY, e.target);
    }, { passive: true });
    scrollEl.addEventListener('touchmove', e => {
      if (pulling && e.touches.length === 1) movePull(e.touches[0].clientY);
    }, { passive: true });
    scrollEl.addEventListener('touchend', finishPull, { passive: true });
    scrollEl.addEventListener('touchcancel', finishPull, { passive: true });

    // 电脑端漫步模式支持鼠标按住空白处下拉或顶部滚轮继续上滚触发再次漫步
    scrollEl.addEventListener('mousedown', e => {
      if (!isReview() || e.button !== 0) return;
      startPull(e.clientY, e.target);
    });
    window.addEventListener('mousemove', e => {
      if (pulling) movePull(e.clientY);
    });
    window.addEventListener('mouseup', () => {
      if (pulling) finishPull();
    });
    scrollEl.addEventListener('wheel', e => {
      if (!isReview() || scrollEl.scrollTop > 0 || e.deltaY >= 0) {
        wheelOverscroll = 0;
        return;
      }
      wheelOverscroll += Math.abs(e.deltaY);
      const h = Math.min(54, Math.round(wheelOverscroll * 0.18));
      ind.style.height = h + 'px';
      ind.style.opacity = String(Math.min(1, h / 42));
      ind.firstElementChild.textContent = h >= 44 ? armedLabel() : idleLabel();
      clearTimeout(wheelResetTimer);
      if (wheelOverscroll >= 260) {
        wheelOverscroll = 0;
        ind.style.height = '0px';
        ind.style.opacity = '0';
        window.JingJiApp?.reshuffleReview?.();
        window.JingJiToast.show('✓ 已换一批漫步笔记', 1500);
        return;
      }
      wheelResetTimer = setTimeout(() => {
        wheelOverscroll = 0;
        ind.style.height = '0px';
        ind.style.opacity = '0';
      }, 280);
    }, { passive: true });
  }

  // 3. Flomo 式手机左边缘右滑拉出侧边栏 + 侧栏内左滑收起手势
  function initMobileSidebarSwipe() {
    let sx = 0, sy = 0, mode = '';
    document.addEventListener('touchstart', e => {
      if (window.innerWidth > 860 || e.touches.length !== 1) { mode = ''; return; }
      const t = e.touches[0];
      const isOpen = document.documentElement.getAttribute('data-mobile-drawer') === '1';
      if (!isOpen && t.clientX <= 28 && !e.target.closest('.lightbox, .modal-backdrop')) {
        sx = t.clientX; sy = t.clientY; mode = 'open';
      } else if (isOpen) {
        sx = t.clientX; sy = t.clientY; mode = 'close';
      } else {
        mode = '';
      }
    }, { passive: true });

    document.addEventListener('touchend', e => {
      if (!mode) return;
      const curMode = mode;
      mode = '';
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - sx;
      const dy = Math.abs(t.clientY - sy);
      if (curMode === 'open' && dx > 52 && dy < 60) {
        window.JingJiApp?.setMobileDrawer?.(true);
      } else if (curMode === 'close' && dx < -52 && dy < 65) {
        window.JingJiApp?.setMobileDrawer?.(false);
      }
    }, { passive: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initMobileKeyboardGuard();
    attachPullToRefresh(document.getElementById('streamWorkspace'));
    initMobileSidebarSwipe();
  });
})();
