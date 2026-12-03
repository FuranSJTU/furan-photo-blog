// Lightbox 核心模块（M3 / T3.3–T3.6；灯箱改版为 Apple 官网 Photo Spotlight 组图）
// 零硬编码：照片数据由 Lightbox.astro 注入，行为全部由本模块实现。
// 特性：hash 深链同步、键盘 ←/→/Esc、触摸滑动、焦点陷阱与还原、
// 背景滚动锁定、相邻照片预加载、prefers-reduced-motion 降级。

import { animateLightbox, animatePanel, flyPhoto, motionDuration, motionEnabled } from './lightbox-motion';

export interface LightboxTier { avif: string; webp: string }

export interface LightboxPhoto {
  id: string;
  title: string;
  alt: string;
  description: string;
  takenAt: string;
  width: number;
  height: number;
  reflection?: string;
  thumb: LightboxTier;
  large: LightboxTier;
  /** 全部派生档位，键为宽度（400/800/1200/1600/2400） */
  tiers: Record<number, LightboxTier>;
}

/** 按宽度升序生成 srcset 字符串（指定格式） */
function tierSrcset(tiers: Record<number, LightboxTier>, format: 'avif' | 'webp'): string {
  return Object.keys(tiers)
    .map(Number)
    .sort((a, b) => a - b)
    .filter((w) => tiers[w])
    .map((w) => `${tiers[w][format]} ${w}w`)
    .join(', ');
}

/** 取最大可用档位 */
function largestTier(tiers: Record<number, LightboxTier>): LightboxTier {
  const widths = Object.keys(tiers).map(Number).sort((a, b) => a - b);
  return tiers[widths[widths.length - 1]];
}

/** 取满足目标像素宽度的最小档位；都不够时用最大档（即源图上限） */
function pickTier(tiers: Record<number, LightboxTier>, need: number): number {
  const widths = Object.keys(tiers)
    .map(Number)
    .sort((a, b) => a - b);
  return widths.find((w) => w >= need) ?? widths[widths.length - 1];
}

const SWIPE_THRESHOLD = 48;
const SWIPE_VELOCITY = 0.42;
const DRAG_DISMISS = 105;
const DOTS_MAX = 8;
/** 灯箱舞台近似宽度表达式：宽屏扣除侧栏 320px + 间距与内边距，窄屏只留边距 */
const SIZES_EXPR = '(min-width: 1280px) calc(100vw - 440px), calc(100vw - 160px)';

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
  const single = photos.length === 1;

  let dialogEl: HTMLDialogElement | null = null;
  let activeIndex = 0;
  let lastTrigger: HTMLElement | null = null;
  let focusables: HTMLElement[] = [];
  let media: HTMLDivElement;
  let layers: HTMLDivElement;
  let highImage: HTMLImageElement;
  let stackOne: HTMLImageElement;
  let stackTwo: HTMLImageElement;
  let dotsWrap: HTMLElement;
  let caption: HTMLElement;
  let opening: Animation | undefined;
  let change: Animation | undefined;
  let retreat: Animation | undefined;
  let closingMotion: Animation | undefined;
  let stackMotion: Animation[] = [];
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
    if (single) dlg.setAttribute('data-single', '');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lightbox__close';
    closeBtn.setAttribute('aria-label', '关闭（Esc）');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    closeBtn.addEventListener('click', () => close());

    // 左栏：眉题 / 标题 / 描述 / 反思 / 日期
    caption = document.createElement('aside');
    caption.className = 'lightbox__info';
    caption.setAttribute('aria-live', 'polite');

    const eyebrow = document.createElement('p');
    eyebrow.className = 'lightbox__eyebrow';
    const title = document.createElement('p');
    title.className = 'lightbox__title';
    const desc = document.createElement('p');
    desc.className = 'lightbox__desc';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'lightbox__more';
    more.textContent = '展开全文';
    more.hidden = true;
    more.addEventListener('click', () => {
      const expanded = desc.hasAttribute('data-expanded');
      if (expanded) desc.removeAttribute('data-expanded');
      else desc.setAttribute('data-expanded', '');
      more.textContent = expanded ? '展开全文' : '收起';
    });
    const reflection = document.createElement('blockquote');
    reflection.className = 'lightbox__reflection';
    const date = document.createElement('p');
    date.className = 'lightbox__date';
    caption.append(eyebrow, title, desc, more, reflection, date);

    // 右侧舞台：两层堆叠缩略图 + 当前照片
    const stage = document.createElement('div');
    stage.className = 'lightbox__stage';
    const stacks = document.createElement('div');
    stacks.className = 'lightbox__stacks';
    stacks.setAttribute('aria-hidden', 'true');
    stackTwo = document.createElement('img');
    stackTwo.className = 'lightbox__stack lightbox__stack--2';
    stackTwo.alt = '';
    stackTwo.loading = 'lazy';
    stackOne = document.createElement('img');
    stackOne.className = 'lightbox__stack lightbox__stack--1';
    stackOne.alt = '';
    stackOne.loading = 'lazy';
    stacks.append(stackTwo, stackOne);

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
    media.append(layers);
    stage.append(stacks, media);

    // 底栏：分页 + 圆形箭头
    const bar = document.createElement('footer');
    bar.className = 'lightbox__bar';
    dotsWrap = document.createElement('div');
    dotsWrap.className = 'lightbox__dots';
    dotsWrap.setAttribute('role', 'group');
    dotsWrap.setAttribute('aria-label', '照片分页');

    const arrows = document.createElement('div');
    arrows.className = 'lightbox__arrows';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'lightbox__arrow lightbox__arrow--prev';
    prevBtn.setAttribute('aria-label', '上一张（←）');
    prevBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
    prevBtn.addEventListener('click', (event) => { event.stopPropagation(); step(-1); });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lightbox__arrow lightbox__arrow--next';
    nextBtn.setAttribute('aria-label', '下一张（→）');
    nextBtn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    nextBtn.addEventListener('click', (event) => { event.stopPropagation(); step(1); });

    arrows.append(prevBtn, nextBtn);
    bar.append(dotsWrap, arrows);

    const grid = document.createElement('div');
    grid.className = 'lightbox__grid';
    grid.append(caption, stage);

    dlg.append(closeBtn, grid, bar);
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
    buildPager();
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

  /** 分页：≤ 8 张用圆点，> 8 张用 44px 缩略图条 */
  function buildPager(): void {
    const useThumbs = photos.length > DOTS_MAX;
    dotsWrap.replaceChildren();
    dotsWrap.className = useThumbs ? 'lightbox__thumbs' : 'lightbox__dots';
    dotsWrap.setAttribute('aria-label', useThumbs ? '照片缩略图' : '照片分页');

    photos.forEach((photo, index) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = useThumbs ? 'lightbox__thumb' : 'lightbox__dot';
      dot.dataset.index = String(index);
      dot.setAttribute('aria-label', `第 ${index + 1} 张：${photo.title}`);
      if (useThumbs) {
        const thumb = document.createElement('img');
        thumb.src = photo.thumb.webp;
        thumb.alt = '';
        thumb.loading = 'lazy';
        dot.append(thumb);
      }
      dot.addEventListener('click', () => {
        if (index !== activeIndex) showPhoto(index, { direction: Math.sign(index - activeIndex) || 1 });
      });
      dotsWrap.append(dot);
    });
  }

  function syncPager(): void {
    const items = Array.from(dotsWrap.children) as HTMLElement[];
    items.forEach((item, index) => {
      if (index === activeIndex) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    });
    const current = items[activeIndex];
    if (!current) return;
    const useThumbs = dotsWrap.classList.contains('lightbox__thumbs');
    current.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: useThumbs && motionEnabled() ? 'smooth' : 'auto',
    });
  }

  /** 把照片框限制在真实像素以内：宁可留黑边，也不要把 800 档拉成 910 显示 */
  function capMedia(width: number, height: number): void {
    if (!width || !height) return;
    media.style.maxWidth = `${width}px`;
    media.style.maxHeight = `${height}px`;
  }

  function showPhoto(index: number, opts: { updateHash?: boolean; direction?: number } = {}): void {
    const n = photos.length;
    activeIndex = ((index % n) + n) % n;
    const photo = photos[activeIndex];

    if (!dialogEl) return;
    const img = dialogEl.querySelector<HTMLImageElement>('.lightbox__img');
    const source = dialogEl.querySelector<HTMLSourceElement>('.lightbox__stage source');
    if (!img || !source) return;

    opening?.cancel();
    change?.cancel();
    retreat?.cancel();
    const direction = opts.direction ?? 0;
    if (direction && motionEnabled()) {
      fanSwitch(direction);
    }

    const webpSrcset = tierSrcset(photo.tiers, 'webp');
    const avifSrcset = tierSrcset(photo.tiers, 'avif');
    const fallback = largestTier(photo.tiers).webp;
    source.srcset = avifSrcset;
    img.srcset = webpSrcset;
    img.sizes = SIZES_EXPR;
    img.src = fallback;
    img.alt = photo.alt || photo.title;
    img.width = photo.width;
    img.height = photo.height;
    // 不放大：显示尺寸不超过实际可用的像素，避免把小图拉大后发虚
    capMedia(photo.width, photo.height);
    const token = ++sequence;
    if (typeof highImage.decode === 'function') {
      highImage.classList.remove('lightbox__high--ready');
      void highImage.decode().then(() => {
        if (token !== sequence) return;
        highImage.classList.add('lightbox__high--ready');
        capMedia(highImage.naturalWidth, highImage.naturalHeight);
        preloadAdjacent(activeIndex);
      }).catch(() => {});
    }
    // 模态框布局完成后按舞台真实宽度显式选档：
    // 低清层回填 sizes 让浏览器重选；高清层直接按「显示宽度 × DPR」取最小够用档，
    // 避免 srcset 在布局未就绪时误选满分辨率档、白下几 MB。
    requestAnimationFrame(() => {
      const w = media.clientWidth;
      if (!w || token !== sequence) return;
      img.sizes = `${w}px`;
      const need = Math.round(w * (window.devicePixelRatio || 1));
      const tier = pickTier(photo.tiers, need);
      highImage.removeAttribute('srcset');
      highImage.removeAttribute('sizes');
      highImage.src = photo.tiers[tier].webp;
    });

    // 堆叠层：下一张 / 再下一张
    if (n > 1) {
      stackOne.src = photos[(activeIndex + 1) % n].thumb.webp;
      stackTwo.src = photos[(activeIndex + 2) % n].thumb.webp;
    }

    const update = (selector: string, value: string, hideEmpty = false) => {
      const element = dialogEl?.querySelector<HTMLElement>(selector);
      if (element) {
        element.textContent = value;
        if (hideEmpty) element.hidden = !value;
      }
    };
    const counter = n > 1 ? ` · ${String(activeIndex + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}` : '';
    update('.lightbox__eyebrow', `精选${counter}${photo.takenAt ? ` · ${photo.takenAt}` : ''}`);
    update('.lightbox__title', photo.title);
    update('.lightbox__desc', photo.description || '', true);
    update('.lightbox__reflection', photo.reflection || '', true);
    update('.lightbox__date', photo.takenAt);

    // 描述折叠：内容超长才给“展开全文”
    const descEl = dialogEl.querySelector<HTMLElement>('.lightbox__desc');
    const moreEl = dialogEl.querySelector<HTMLButtonElement>('.lightbox__more');
    if (descEl && moreEl) {
      descEl.removeAttribute('data-expanded');
      moreEl.textContent = '展开全文';
      const clampLines = window.matchMedia?.('(max-width: 899px)').matches ? 2 : 6;
      moreEl.hidden = !photo.description || photo.description.length <= clampLines * 30;
    }

    syncPager();
    dialogEl.setAttribute('aria-label', `照片查看器：${photo.title}`);

    if (opts.updateHash !== false) {
      const newHash = `#${photo.id}`;
      if (location.hash !== newHash) history.pushState(null, '', newHash);
    }
  }

  /** fan 切换：前台图退出 → 堆叠 1 浮到前台 → 堆叠 2 补位 → 堆叠 1 换成新下一张 */
  function fanSwitch(direction: number): void {
    if (!dialogEl) return;
    const slide = `calc(var(--motion-slide) * ${direction})`;
    stackMotion.forEach((item) => item.cancel());
    stackMotion = [];

    // ① 前台图向切换方向滑出淡出
    const existing = highImage.classList.contains('lightbox__high--ready') ? highImage : layers.querySelector('img');
    if (existing && existing.complete && existing.naturalWidth && typeof layers.animate === 'function') {
      const outgoing = document.createElement('img');
      outgoing.alt = '';
      outgoing.setAttribute('aria-hidden', 'true');
      outgoing.className = 'lightbox__outgoing';
      outgoing.src = (existing as HTMLImageElement).currentSrc || (existing as HTMLImageElement).src;
      media.append(outgoing);
      retreat = animateLightbox(outgoing, [
        { transform: 'none', opacity: 1 },
        { transform: `translateX(calc(${slide} * -1))`, opacity: 0 },
      ], '--dur-hover', '--ease-in');
      if (retreat) void retreat.finished.catch(() => {}).finally(() => outgoing.remove());
      else outgoing.remove();
    }

    // ②③ 堆叠层前移：14px/.985/.5 → 0/1/1；28px/.97/.25 → 14px/.985/.5
    const one = animateLightbox(stackOne, [
      { transform: 'translateX(var(--lb-stack-offset)) scale(0.985)', opacity: 0.5 },
      { transform: 'translateX(0) scale(1)', opacity: 1 },
    ], '--dur-modal', '--ease-out');
    const two = animateLightbox(stackTwo, [
      { transform: 'translateX(calc(var(--lb-stack-offset) * 2)) scale(0.97)', opacity: 0.25 },
      { transform: 'translateX(var(--lb-stack-offset)) scale(0.985)', opacity: 0.5 },
    ], '--dur-modal', '--ease-out');
    // ④ 新图从切换方向淡入
    change = animateLightbox(layers, [
      { transform: `translateX(${slide})`, opacity: 0.36 },
      { transform: 'none', opacity: 1 },
    ], '--dur-modal', '--ease-out');
    if (one) stackMotion.push(one);
    if (two) stackMotion.push(two);

    // 左栏文字跟着淡入
    const info = dialogEl.querySelector('.lightbox__info');
    if (info) {
      const text = animateLightbox(info, [
        { opacity: 0, transform: `translateX(${direction > 0 ? '10px' : '-10px'})` },
        { opacity: 1, transform: 'none' },
      ], '--dur-ui', '--ease-out');
      if (text) stackMotion.push(text);
    }
  }

  function step(delta: number): void {
    if (!closing && photos.length > 1) showPhoto(activeIndex + delta, { direction: delta });
  }

  function preloadAdjacent(index: number): void {
    const n = photos.length;
    // 预加载按当前舞台所需的档位取，不直接拉满分辨率档（可能几 MB）
    const w = media.clientWidth || 900;
    const need = Math.round(w * (window.devicePixelRatio || 1));
    const tierUrl = (i: number) => photos[(i + n) % n].tiers[pickTier(photos[(i + n) % n].tiers, need)]?.webp;
    const urls = new Set([tierUrl(index + 1), tierUrl(index - 1)].filter(Boolean) as string[]);
    urls.delete(tierUrl(index) ?? '');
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
    const panel = animatePanel(dialogEl, 'in');
    if (panel) opening = panel;
    const fly = flyPhoto(dialogEl, media, trigger?.querySelector('img'), photo.width, photo.height);
    if (fly && opening) opening = fly;
    else if (fly) opening = fly;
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
    stackMotion.forEach((item) => item.cancel());
    dialog.setAttribute('data-closing', '');
    const photo = photos[activeIndex];
    const trigger = lastTrigger?.dataset.photoId === photo.id
      ? lastTrigger : cards.find((card) => card.dataset.photoId === photo.id);
    retreat?.cancel();
    const panel = animatePanel(dialog, 'out');
    closingMotion = flyPhoto(dialog, media, trigger?.querySelector('img'), photo.width, photo.height, true)
      ?? panel
      ?? animateLightbox(media, [{ opacity: 1 }, { opacity: 0 }], '--dur-ui', '--ease-in');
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
