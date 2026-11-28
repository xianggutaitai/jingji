/* ══════════════ 静记 · 移动端原生级触控增强 (mobile-ux.js) ══════════════
 * 1. 速记流与文稿列表顶部「下拉刷新云同步」（Pull-to-Refresh），单手顺滑触发 Google 云盘合并。
 * 2. 手机文稿编辑页「左边缘右滑返回列表」，符合 iOS 原生肌肉记忆。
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
  // 1. 下拉刷新云同步
  function attachPullToRefresh(scrollEl) {
    if (!scrollEl) return;
    const ind = document.createElement('div');
    ind.className = 'ptr-indicator';
    ind.innerHTML = '<span>↓ 下拉同步云端笔记</span>';
    scrollEl.prepend(ind);

    let startY = 0;
    let pulling = false;
    let armed = false;

    scrollEl.addEventListener('touchstart', e => {
      if (scrollEl.scrollTop > 2 || e.touches.length !== 1) { pulling = false; return; }
      // 若手指落在编辑器输入区内则不劫持下拉
      if (e.target.closest('.jje-rich, .jje-source, textarea, input')) { pulling = false; return; }
      startY = e.touches[0].clientY;
      pulling = true;
      armed = false;
    }, { passive: true });

    scrollEl.addEventListener('touchmove', e => {
      if (!pulling) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 12) {
        ind.style.height = '0px';
        ind.style.opacity = '0';
        armed = false;
        return;
      }
      const h = Math.min(62, Math.round((dy - 12) * 0.45));
      ind.style.height = h + 'px';
      ind.style.opacity = String(Math.min(1, h / 46));
      if (h >= 48) {
        armed = true;
        ind.firstElementChild.textContent = '↑ 松手立即双向同步';
      } else {
        armed = false;
        ind.firstElementChild.textContent = '↓ 下拉同步云端笔记';
      }
    }, { passive: true });

    const finishPull = async () => {
      if (!pulling) return;
      pulling = false;
      if (armed && window.JingJiCloud?.syncNow) {
        ind.style.height = '44px';
        ind.style.opacity = '1';
        ind.firstElementChild.textContent = '↻ 正在同步静记同步库…';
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
      ind.style.height = '0px';
      ind.style.opacity = '0';
      armed = false;
    };

    scrollEl.addEventListener('touchend', finishPull, { passive: true });
    scrollEl.addEventListener('touchcancel', finishPull, { passive: true });
  }

  // 2. 手机文稿阅读/编辑页左边缘右滑返回列表
  function initEdgeSwipeBack() {
    let sx = 0, sy = 0, tracking = false;
    document.addEventListener('touchstart', e => {
      if (window.innerWidth > 860 || e.touches.length !== 1) { tracking = false; return; }
      if (document.documentElement.getAttribute('data-mobile-doc') !== 'open') { tracking = false; return; }
      const t = e.touches[0];
      if (t.clientX <= 26) {
        sx = t.clientX;
        sy = t.clientY;
        tracking = true;
      } else {
        tracking = false;
      }
    }, { passive: true });

    document.addEventListener('touchend', e => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - sx;
      const dy = Math.abs(t.clientY - sy);
      if (dx > 75 && dy < 55) {
        document.getElementById('btnMobileBackToList')?.click();
      }
    }, { passive: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    attachPullToRefresh(document.getElementById('streamWorkspace'));
    attachPullToRefresh(document.getElementById('docCardsList'));
    initEdgeSwipeBack();
  });
})();
