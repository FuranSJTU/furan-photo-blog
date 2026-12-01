import type { PhotoEntry } from '@/data/types';

export function photoSrcset(photo: PhotoEntry, format: 'avif' | 'webp'): string {
  return ([400, 800, 1600] as const)
    .filter((width) => photo.src[width])
    .map((width) => `${photo.src[width][format]} ${width}w`)
    .join(', ');
}
