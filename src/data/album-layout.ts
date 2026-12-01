import type { PhotoEntry } from '@/data/types';

export function photoRows(photos: PhotoEntry[]) {
  const rows: PhotoEntry[][] = [];
  for (let index = 0; index < photos.length;) {
    const size = photos.length - index === 4 ? 2 : 3;
    rows.push(photos.slice(index, index + size));
    index += size;
  }
  return rows;
}

export function rowLayout(row: PhotoEntry[]) {
  const ratios = row.map(({ width, height }) => width / height);
  const mobileRatios = row.length === 3 ? ratios.slice(1) : ratios;
  const total = ratios.reduce((sum, ratio) => sum + ratio, 0);
  const mobileTotal = mobileRatios.reduce((sum, ratio) => sum + ratio, 0);
  const columns = (weights: number[]) => weights.map((ratio) => `minmax(0, ${ratio}fr)`).join(' ');
  return {
    columns: columns(ratios),
    mobileColumns: columns(mobileRatios),
    sizes: ratios.map((ratio, index) => {
      const fraction = ratio / total;
      const mobileFraction = row.length === 3 && index === 0 ? 1 : ratio / mobileTotal;
      return [
        `(min-width: 1200px) ${Math.round(860 * fraction)}px`,
        `(min-width: 900px) ${Math.round(72 * fraction)}vw`,
        `(min-width: 640px) ${Math.round(94 * fraction)}vw`,
        `${Math.round(94 * mobileFraction)}vw`,
      ].join(', ');
    }),
  };
}
