/**
 * 照片卡片渐进增强（M3）
 * - 视口外的卡片进入时淡入上移；首屏卡片不参与，避免影响 LCP
 * - 图片解码完成后淡入，占位主色到照片平滑过渡
 * - 全部行为尊重 prefers-reduced-motion
 */
const REVEAL_STAGGER_LIMIT = 6;

export function enhancePhotoCards() {
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  if (!motion.matches) return;

  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-photo-reveal]'));

  for (const item of items) {
    const image = item.querySelector('img');
    if (!image || image.complete) continue;
    image.addEventListener('load', () => {
      void image.decode().then(() => {
        if (motion.matches) image.setAttribute('data-photo-loaded', '');
      }).catch(() => {});
    }, { once: true });
  }

  if (!('IntersectionObserver' in window)) return;

  const observer = new IntersectionObserver((entries) => {
    let step = 0;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      if (!motion.matches || entry.target.contains(document.activeElement)) continue;
      const index = Math.min(step++, REVEAL_STAGGER_LIMIT - 1);
      entry.target.setAttribute('style', `--reveal-index: ${index}`);
      entry.target.setAttribute('data-revealed', '');
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -4% 0px' });

  for (const item of items) {
    if (item.getBoundingClientRect().top < window.innerHeight) continue;
    observer.observe(item);
  }
}
