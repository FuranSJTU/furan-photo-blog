// Lightbox 核心模块（M3 / T3.3–T3.6）
// 零硬编码：照片数据由 Lightbox.astro 注入，行为全部由本模块实现。
// 特性：hash 深链同步、键盘 ←/→/Esc、触摸滑动、焦点陷阱与还原、
// 背景滚动锁定、相邻照片预加载、prefers-reduced-motion 降级。

export interface LightboxPhoto {
  id: string;
  title: string;
  alt: string;
  description: string;
  takenAt: string;
  width: number;
  height: number;
  large: { avif: string; webp: string };
}

const SWIPE_THRESHOLD = 48; // px，超过才触发切换

/**
 * 读取由 Lightbox.astro 的 define:vars 脚本挂到 window 上的照片数据。
 * （Astro 7 会把 define:vars 内联为 module 脚本中的 const 声明，
 *  统一由该脚本挂全局，避免 JSON 解析对注入格式的依赖。）
 */
function readData(): LightboxPhoto[] {
  const w = window as unknown as { __LIGHTBOX_DATA__?: LightboxPhoto[] };
  return w.__LIGHTBOX_DATA__ || [];
}

export function initLightbox(root: HTMLElement): void {
  const photos = readData();
  if (photos.length === 0) return;

  const byId = new Map(photos.map((photo, index) => [photo.id, index]));
  const cards = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-photo-id]'));
  if (cards.length === 0) return;

  let dialogEl: HTMLDialogElement | null = null;
  let activeIndex = 0;
  let lastTrigger: HTMLElement | null = null;
  let focusables: HTMLElement[] = [];
  let touchStartX = 0;
  let touchStartY = 0;

  // ------------------------------------------------------------ 构建对话框

  function buildDialog(): HTMLDialogElement {
    const dlg = document.createElement('dialog');
    dlg.id = 'lightbox';
    dlg.className = 'lightbox';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-label', '照片查看器');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lightbox__close';
    closeBtn.setAttribute('aria-label', '关闭（Esc）');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    closeBtn.addEventListener('click', () => close());

    const navWrap = document.createElement('div');
    navWrap.className = 'lightbox__nav';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'lightbox__arrow lightbox__arrow--prev';
    prevBtn.setAttribute('aria-label', '上一张（←）');
    prevBtn.innerHTML = '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
    prevBtn.addEventListener('click', () => step(-1));

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lightbox__arrow lightbox__arrow--next';
    nextBtn.setAttribute('aria-label', '下一张（→）');
    nextBtn.innerHTML = '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    nextBtn.addEventListener('click', () => step(1));

    navWrap.append(prevBtn, nextBtn);

    const stage = document.createElement('div');
    stage.className = 'lightbox__stage';
    stage.addEventListener('click', (e) => {
      // 点图本身或遮罩空白处关闭；按钮点击不触发
      const target = e.target as HTMLElement;
      if (target.closest('button')) return;
      close();
    });

    const img = document.createElement('img');
    img.className = 'lightbox__img';
    img.alt = '';
    img.decoding = 'async';

    const srcsetSource = document.createElement('source');
    srcsetSource.type = 'image/avif';
    const picture = document.createElement('picture');
    picture.append(srcsetSource, img);

    const caption = document.createElement('div');
    caption.className = 'lightbox__caption';
    caption.setAttribute('aria-live', 'polite');
    const captionTitle = document.createElement('p');
    captionTitle.className = 'lightbox__title';
    const captionDesc = document.createElement('p');
    captionDesc.className = 'lightbox__desc';
    const captionDate = document.createElement('p');
    captionDate.className = 'lightbox__date';
    caption.append(captionTitle, captionDesc, captionDate);

    stage.append(picture, caption);
    dlg.append(closeBtn, navWrap, stage);
    document.body.append(dlg);

    dlg.addEventListener('close', () => {
      // 关闭后焦点回到触发元素（T3.4）
      lastTrigger?.focus();
    });

    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(1);
        return;
      }
      if (e.key === 'Tab') trapFocus(e);
    });

    // 触摸滑动（T3.3）
    stage.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      touchStartX = t.clientX;
      touchStartY = t.clientY;
    }, { passive: true });

    stage.addEventListener('touchend', (e) => {
      const t = e.changedTouches[0];
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      if (Math.abs(dx) > SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy) * 1.5) {
        step(dx < 0 ? 1 : -1);
      }
    }, { passive: true });

    return dlg;
  }

  // ------------------------------------------------------------ 展示与导航

  function showPhoto(index: number, opts: { updateHash?: boolean } = {}): void {
    const n = photos.length;
    activeIndex = ((index % n) + n) % n;
    const photo = photos[activeIndex];

    if (!dialogEl) return;
    const img = dialogEl.querySelector<HTMLImageElement>('.lightbox__img');
    const source = dialogEl.querySelector<HTMLSourceElement>('.lightbox__stage source');
    const caption = dialogEl.querySelector<HTMLDivElement>('.lightbox__caption');
    if (!img || !source || !caption) return;

    // 先换图再改 hash（T3.3 深链同步）
    source.srcset = photo.large.avif;
    img.src = photo.large.webp;
    img.alt = photo.alt || photo.title;
    img.width = photo.width;
    img.height = photo.height;
    if (!img.classList.contains('lightbox__img--ready')) {
      img.classList.add('lightbox__img--ready');
    }

    const titleEl = caption.querySelector<HTMLElement>('.lightbox__title');
    const descEl = caption.querySelector<HTMLElement>('.lightbox__desc');
    const dateEl = caption.querySelector<HTMLElement>('.lightbox__date');
    if (titleEl) titleEl.textContent = photo.title;
    if (descEl) {
      descEl.textContent = photo.description || '';
      descEl.hidden = !photo.description;
    }
    if (dateEl) dateEl.textContent = photo.takenAt;
    dialogEl.setAttribute('aria-label', `照片查看器：${photo.title}`);

    // 相邻预加载（T3.5）：当前 + 前后一张的 1600 档
    preloadAdjacent(activeIndex);

    if (opts.updateHash !== false) {
      const newHash = `#${photo.id}`;
      if (location.hash !== newHash) {
        history.pushState(null, '', newHash);
      }
    }
  }

  function step(delta: number): void {
    showPhoto(activeIndex + delta);
  }

  function preloadAdjacent(index: number): void {
    const n = photos.length;
    for (const offset of [1, -1]) {
      const neighbor = photos[((index + offset) % n + n) % n];
      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'image';
      link.href = neighbor.large.webp;
      link.id = `preload-${neighbor.id}`;
      if (!document.getElementById(link.id)) document.head.append(link);
    }
    // 清理远离当前项的预加载，避免无谓请求
    for (const offset of [2, -2, 3, -3]) {
      const neighbor = photos[((index + offset) % n + n) % n];
      document.getElementById(`preload-${neighbor.id}`)?.remove();
    }
  }

  function open(index: number, trigger: HTMLElement | null): void {
    lastTrigger = trigger;
    if (!dialogEl) dialogEl = buildDialog();
    // 打开前锁定背景滚动（T3.4）：showModal 的 backdrop 已挡住交互，
    // 再禁止滚动，防止移动端背景穿透。
    document.documentElement.style.overflow = 'hidden';
    showPhoto(index, { updateHash: trigger !== null });
    dialogEl.showModal();
    updateFocusables();
    dialogEl.querySelector<HTMLButtonElement>('.lightbox__close')?.focus();
  }

  function close(clearHash = true): void {
    if (!dialogEl || !dialogEl.open) return;
    document.documentElement.style.overflow = '';
    dialogEl.close();
    // 清除 hash（保留滚动位置）
    if (clearHash) history.pushState(null, '', location.pathname + location.search);
  }

  // ------------------------------------------------------------ 焦点管理

  function updateFocusables(): void {
    if (!dialogEl) return;
    focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
  }

  function trapFocus(e: KeyboardEvent): void {
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  // ------------------------------------------------------------ 事件绑定

  for (const card of cards) {
    const index = byId.get(card.dataset.photoId ?? '');
    if (index !== undefined) card.addEventListener('click', () => open(index, card));
  }

  // 直接访问深链或使用浏览器历史导航时，沿用现有记录。
  function syncFromHash(): void {
    const index = byId.get(location.hash.slice(1));
    if (index === undefined) {
      close(false);
    } else if (!dialogEl?.open) {
      open(index, null);
    } else if (index !== activeIndex) {
      showPhoto(index, { updateHash: false });
    }
  }

  window.addEventListener('hashchange', syncFromHash);
  window.addEventListener('popstate', syncFromHash);

  // 灯箱开着时按 Tab：若焦点逃逸到背景，拉回对话框（兜底）
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !dialogEl?.open) return;
    if (!dialogEl.contains(document.activeElement)) {
      e.preventDefault();
      focusables[0]?.focus();
    }
  });

  // 初始深链
  if (location.hash) {
    syncFromHash();
  }
}
