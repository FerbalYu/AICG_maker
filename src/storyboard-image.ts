import { API_BASE_URL, type StoryboardAnalysisResponse } from './api';
import { STORYBOARD_SCENE_SHEET_LABEL, storyboardBoardPrompt } from '../shared/storyboard-board';

/**
 * One board contains one keyframe per planned shot, ordered left-to-right then down.
 * 机位号与机位表由 shared/storyboard-board.ts 决定，这里只补取类（参考图排版要用 canvas）。
 */
export function storyboardImagePrompt(plan: StoryboardAnalysisResponse, referenceCount: number, hasSceneSheet = false): string {
  return storyboardBoardPrompt(plan, referenceCount, { hasSceneSheet });
}

/**
 * Existing image editing accepts one reference: combine multiple originals without dropping any.
 *
 * 选了场景模型图时它排在第一格并标 `Reference S1`，外观图从 `Reference 1` 开始——
 * 编号与提示词里的分工句必须一致，否则模型会把 S1 当成第 1 张外观图。
 */
export async function storyboardImageReference(urls: string[], sceneSheetUrl?: string): Promise<string> {
  const tiles = sceneSheetUrl ? [sceneSheetUrl, ...urls] : urls;
  const labels = sceneSheetUrl
    ? [`Reference ${STORYBOARD_SCENE_SHEET_LABEL}`, ...urls.map((_url, index) => `Reference ${index + 1}`)]
    : tiles.map((_url, index) => `Reference ${index + 1}`);
  if (tiles.length === 1 && !sceneSheetUrl) return tiles[0];
  const columns = Math.min(tiles.length, 3);
  const tile = 512;
  const label = 40;
  const canvas = document.createElement('canvas');
  canvas.width = columns * tile;
  canvas.height = Math.ceil(tiles.length / columns) * (tile + label);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#202024';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = '24px sans-serif';
  context.textAlign = 'center';
  for (const [index, url] of tiles.entries()) {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = url.startsWith('/media/') ? `${API_BASE_URL}${url}` : url;
    await image.decode();
    const scale = Math.min((tile - 24) / image.naturalWidth, (tile - 24) / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const x = (index % columns) * tile;
    const y = Math.floor(index / columns) * (tile + label);
    context.drawImage(image, x + (tile - width) / 2, y + (tile - height) / 2, width, height);
    context.fillStyle = '#ffffff';
    context.fillText(labels[index], x + tile / 2, y + tile + 28);
  }
  return canvas.toDataURL('image/png');
}
