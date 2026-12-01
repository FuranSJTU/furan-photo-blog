export function enhancePhotoCards() {
  const motion = matchMedia('(prefers-reduced-motion: no-preference)');
  if (!motion.matches || !('IntersectionObserver' in window)) return;

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      if (motion.matches && !entry.target.contains(document.activeElement)) {
        entry.target.setAttribute('data-revealed', '');
      }
    }
  }, { threshold: 0.12 });

  for (const item of document.querySelectorAll<HTMLElement>('[data-photo-reveal]')) {
    if (item.getBoundingClientRect().top < window.innerHeight) continue;
    observer.observe(item);
    const image = item.querySelector('img');
    if (!image || image.complete) continue;
    image.addEventListener('load', () => {
      void image.decode().then(() => {
        if (motion.matches) image.setAttribute('data-photo-loaded', '');
      }).catch(() => {});
    }, { once: true });
  }
}
