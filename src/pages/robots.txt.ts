/**
 * robots.txt（M5 / T5.3）
 * 允许全部页面抓取，并指向 sitemap。
 * 不放 /photos/ 的 Disallow：照片页需被搜索引擎收录（分享友好）。
 */
interface Params {
  site: URL;
}

// Astro 的 site 已含末尾斜杠（http://host/），直接拼接路径即可
const joinUrl = (base: URL, p: string) => new URL(p.replace(/^\//, ''), base).href;

export async function GET({ site }: Params) {
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${joinUrl(site, '/sitemap.xml')}\n`;
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
