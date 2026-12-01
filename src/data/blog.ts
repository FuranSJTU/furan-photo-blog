import { getCollection } from 'astro:content';
import photosData from '@/data/photos.json';
import type { PhotoEntry } from '@/data/types';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'UTC' });

export async function getPublishedPosts() {
  const posts = await getCollection('blog', ({ data }) => !data.draft);
  return posts.sort((a, b) => b.data.published.localeCompare(a.data.published) || a.id.localeCompare(b.id));
}

export const blogDate = (date: string) => dateFormatter.format(new Date(`${date}T00:00:00Z`));
export const blogHref = (id: string) => `/blog/${encodeURIComponent(id)}/`;

export function blogCover(id?: string): PhotoEntry | undefined {
  return photosData.photos.find((photo) => photo.id === id) as PhotoEntry | undefined;
}
