// 站点级配置：名称、导航、联系方式等。
// 文案正式稿由站长定稿（见 docs/SITE_CONTENT.md），改这里即可全站生效。

export interface NavItem {
  label: string;
  href: string;
}

export const site = {
  name: '光隙照片集',
  description: '记录日常光景：迪士尼的奇妙瞬间、一尺花园的四季，以及路上的风景与手上的作品。',
  email: 'hello@example.com',
  nav: [
    { label: '首页', href: '/' },
    { label: '博客', href: '/blog/' },
    { label: '关于', href: '/about' },
  ] satisfies NavItem[],
} as const;
