// Lightbox 核心模块（M3 / T3.3–T3.6）
// 零硬编码：照片数据由 Lightbox.astro 注入，行为全部由本模块实现。
// 特性：hash 深链同步、键盘 ←/→/Esc、触摸滑动、焦点陷阱与还原、
// 背景滚动锁定、相邻照片预加载、prefers-reduced-motion 降级。

import { animateLightbox, flyPhoto, motionDuration, motionEnabled } from './lightbox-motion';

export interface LightboxPhoto {
  id: string;
  title: string;
  alt: string;
  description: string;
  takenAt: string;
  width: number;
  height: number;
  reflection?: string;
  thumb: { avif: string; webp: string };
  large: { avif: string; webp: string };
}

const SWIPE_THRESHOLD = 48;
const SWIPE_VELOCITY = 0.42;
const DRAG_DISMISS = 105;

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
  let media: HTMLDivElement;
  let layers: HTMLDivElement;
  let highImage: HTMLImageElement;
  let opening: Animation | undefined;
  let change: Animation | undefined;
  let retreat: Animation | undefined;
  let closingMotion: Animation | undefined;
  let closeState = 0;
  let closing = false;
  let priorOverflow = '';
  let sequence = 0;
  let controlsTimer: number | undefined;
  let ignoreClickUntil = 0;
  const neighbors = new Map<string, HTMLImageElement>();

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
    prevBtn.addEventListener('click', (event) => { event.stopPropagation(); step(-1); });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lightbox__arrow lightbox__arrow--next';
    nextBtn.setAttribute('aria-label', '下一张（→）');
    nextBtn.innerHTML = '<svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    nextBtn.addEventListener('click', (event) => { event.stopPropagation(); step(1); });

    navWrap.append(prevBtn, nextBtn);

    const stage = document.createElement('div');
    stage.className = 'lightbox__stage';
    media = document.createElement('div');
    media.className = 'lightbox__media';
    layers = document.createElement('div');
    layers.className = 'lightbox__layers';
    media.addEventListener('click', () => {
      if (performance.now() >= ignoreClickUntil) close();
    });
    dlg.addEventListener('click', (event) => {
      if (event.target === dlg) {
        const bounds = dlg.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right
          || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
      }
    });

    const img = document.createElement('img');
    img.className = 'lightbox__img';
    img.alt = '';
    img.decoding = 'async';

    const srcsetSource = document.createElement('source');
    srcsetSource.type = 'image/avif';
    const picture = document.createElement('picture');
    picture.append(srcsetSource, img);
    highImage = document.createElement('img');
    highImage.className = 'lightbox__high';
    highImage.alt = '';
    highImage.setAttribute('aria-hidden', 'true');
    layers.append(picture, highImage);
    // 左右箭头随媒体区定位，媒体高度随片幅变化时仍然居中
    media.append(layers, navWrap);

    const caption = document.createElement('div');
    caption.className = 'lightbox__caption';
    caption.setAttribute('aria-live', 'polite');
    const captionTitle = document.createElement('p');
    captionTitle.className = 'lightbox__title';
    const captionDesc = document.createElement('p');
    captionDesc.className = 'lightbox__desc';
    const captionDate = document.createElement('p');
    captionDate.className = 'lightbox__date';
    const reflection = document.createElement('blockquote');
    reflection.className = 'lightbox__reflection';
    const counter = document.createElement('p');
    counter.className = 'lightbox__count';
    const meta = document.createElement('div');
    meta.className = 'lightbox__meta';
    meta.append(captionDate, counter);
    caption.append(meta, captionTitle, captionDesc, reflection);

    stage.append(media, caption);
    dlg.append(closeBtn, stage);
    document.body.append(dlg);

    dlg.addEventListener('close', () => {
      // 关闭后焦点回到触发元素（T3.4）
      lastTrigger?.focus({ preventScroll: true });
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

    dlg.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    dlg.addEventListener('pointermove', wakeControls);
    dlg.addEventListener('pointerdown', wakeControls);
    dlg.addEventListener('focusin', wakeControls);
    media.addEventListener('touchstart', wakeControls, { passive: true });
    bindGestures();
    return dlg;
  }

  // ------------------------------------------------------------ 展示与导航

  function wakeControls(): void {
    if (!dialogEl || !window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    dialogEl.removeAttribute('data-dim-controls');
    window.clearTimeout(controlsTimer);
    controlsTimer = window.setTimeout(() => dialogEl?.setAttribute('data-dim-controls', ''),
      motionDuration(dialogEl, '--duration-controls'));
  }

  function bindGestures(): void {
    let gesture: { x: number; y: number; time: number } | undefined;
    let drag = 0;
    media.addEventListener('touchstart', (event) => {
      const touch = event.touches[0];
      gesture = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, time: performance.now() } : undefined;
    }, { passive: true });
    media.addEventListener('touchmove', (event) => {
      if (!gesture || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const y = touch.clientY - gesture.y;
      if (!motionEnabled()) return;
      drag = y > Math.abs(touch.clientX - gesture.x) * 1.2 ? y * 0.72 : 0;
      layers.style.transform = drag ? `translateY(${drag}px)` : '';
    }, { passive: true });
    function finish(event?: TouchEvent) {
      const start = gesture;
      gesture = undefined;
      if (drag) {
        layers.style.transform = '';
        animateLightbox(layers, [{ transform: `translateY(${drag}px)` }, { transform: 'none' }],
          '--duration-base', '--ease-spring');
        drag = 0;
      }
      if (!start || !event || event.touches.length) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const elapsed = Math.max(1, performance.now() - start.time);
      if (Math.max(Math.abs(dx), Math.abs(dy)) > 14) ignoreClickUntil = performance.now() + 400;
      if (dy > Math.abs(dx) * 1.25 && (dy > DRAG_DISMISS || (dy > 36 && dy / elapsed > SWIPE_VELOCITY))) close();
      else if (Math.abs(dx) > Math.abs(dy) * 1.3
        && (Math.abs(dx) > SWIPE_THRESHOLD || (Math.abs(dx) > 24 && Math.abs(dx) / elapsed > SWIPE_VELOCITY))) step(dx < 0 ? 1 : -1);
    }
    media.addEventListener('touchend', finish, { passive: true });
    media.addEventListener('touchcancel', () => finish(), { passive: true });
  }

  function showPhoto(index: number, opts: { updateHash?: boolean; direction?: number } = {}): void {
    const n = photos.length;
    activeIndex = ((index % n) + n) % n;
    const photo = photos[activeIndex];

    if (!dialogEl) return;
    const img = dialogEl.querySelector<HTMLImageElement>('.lightbox__img');
    const source = dialogEl.querySelector<HTMLSourceElement>('.lightbox__stage source');
    if (!img || !source) return;
    // 对话框宽度随片幅比例收放，照片不留黑边
    dialogEl.style?.setProperty?.('--photo-ratio', String(photo.width / photo.height));

    opening?.cancel();
    change?.cancel();
    retreat?.cancel();
    const direction = opts.direction ?? 0;
    if (direction && motionEnabled()) {
      const existing = highImage.classList.contains('lightbox__high--ready') ? highImage : img;
      if (existing.complete && existing.naturalWidth && typeof layers.animate === 'function') {
        const outgoing = document.createElement('img');
        outgoing.alt = '';
        outgoing.setAttribute('aria-hidden', 'true');
        outgoing.className = 'lightbox__outgoing';
        outgoing.src = existing.currentSrc || existing.src;
        media.insertBefore(outgoing, layers);
        retreat = animateLightbox(outgoing, [
          { transform: 'none', opacity: 1 },
          { transform: `translateX(calc(var(--motion-slide) * ${-Math.sign(direction)}))`, opacity: 0 },
        ], '--duration-base', '--ease-in');
        if (retreat) void retreat.finished.catch(() => {}).finally(() => outgoing.remove());
        else outgoing.remove();
      }
      const travel = `calc(var(--motion-slide) * ${Math.sign(direction)})`;
      change = animateLightbox(layers, [
        { transform: `translateX(${travel})`, opacity: 0.36 },
        { transform: 'none', opacity: 1 },
      ], '--duration-base', '--ease-out');
    }

    source.srcset = photo.thumb.avif;
    img.src = photo.thumb.webp;
    img.alt = photo.alt || photo.title;
    img.width = photo.width;
    img.height = photo.height;
    const token = ++sequence;
    if (typeof highImage.decode === 'function') {
      highImage.classList.remove('lightbox__high--ready');
      highImage.src = photo.large.webp;
      void highImage.decode().then(() => {
        if (token !== sequence) return;
        highImage.classList.add('lightbox__high--ready');
        preloadAdjacent(activeIndex);
      }).catch(() => {});
    }

    const update = (selector: string, value: string, hideEmpty = false) => {
      const element = dialogEl?.querySelector<HTMLElement>(selector);
      if (element) {
        element.textContent = value;
        if (hideEmpty) element.hidden = !value;
      }
    };
    update('.lightbox__title', photo.title);
    update('.lightbox__desc', photo.description || '', true);
    update('.lightbox__reflection', photo.reflection || '', true);
    update('.lightbox__date', photo.takenAt);
    update('.lightbox__count', `${activeIndex + 1} / ${n}`);
    dialogEl.setAttribute('aria-label', `照片查看器：${photo.title}`);

    if (opts.updateHash !== false) {
      const newHash = `#${photo.id}`;
      if (location.hash !== newHash) history.pushState(null, '', newHash);
    }
  }

  function step(delta: number): void {
    if (!closing && photos.length > 1) showPhoto(activeIndex + delta, { direction: delta });
  }

  function preloadAdjacent(index: number): void {
    const n = photos.length;
    const urls = new Set([1, -1].map((offset) => photos[(index + offset + n) % n].large.webp));
    urls.delete(photos[index].large.webp);
    for (const url of neighbors.keys()) if (!urls.has(url)) neighbors.delete(url);
    for (const url of urls) {
      if (neighbors.has(url)) continue;
      const image = new Image();
      image.fetchPriority = 'low';
      image.src = url;
      neighbors.set(url, image);
    }
  }

  function open(index: number, trigger: HTMLElement | null): void {
    lastTrigger = trigger ?? cards.find((card) => card.dataset.photoId === photos[index].id) ?? null;
    if (!dialogEl) dialogEl = buildDialog();
    priorOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    showPhoto(index, { updateHash: trigger !== null });
    dialogEl.showModal();
    updateFocusables();
    dialogEl.querySelector<HTMLButtonElement>('.lightbox__close')?.focus({ preventScroll: true });
    const photo = photos[index];
    opening = flyPhoto(dialogEl, media, trigger?.querySelector('img'), photo.width, photo.height);
    wakeControls();
  }

  function close(clearHash = true): void {
    if (!dialogEl?.open || closing) return;
    const dialog = dialogEl;
    const finish = () => {
      closing = false;
      sequence++;
      document.documentElement.style.overflow = priorOverflow || '';
      if (window.clearTimeout) window.clearTimeout(controlsTimer);
      if (motionEnabled()) dialog.removeAttribute('data-closing');
      dialog.close();
      if (clearHash) history.pushState(null, '', location.pathname + location.search);
    };
    if (!motionEnabled()) {
      finish();
      return;
    }
    closing = true;
    const closeKey = ++closeState;
    opening?.cancel();
    change?.cancel();
    dialog.setAttribute('data-closing', '');
    const photo = photos[activeIndex];
    const trigger = lastTrigger?.dataset.photoId === photo.id
      ? lastTrigger : cards.find((card) => card.dataset.photoId === photo.id);
    retreat?.cancel();
    closingMotion = flyPhoto(dialog, media, trigger?.querySelector('img'), photo.width, photo.height, true)
      ?? animateLightbox(media, [{ opacity: 1 }, { opacity: 0 }], '--duration-base', '--ease-in');
    if (closingMotion) void closingMotion.finished.catch(() => {}).then(() => {
      if (closeKey === closeState) finish();
    });
    else finish();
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
    if (closing && index !== undefined && dialogEl?.open) {
      closeState++;
      closingMotion?.cancel();
      closing = false;
      dialogEl.removeAttribute('data-closing');
    }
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
