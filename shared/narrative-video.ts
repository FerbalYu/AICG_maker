export interface NarrativeShot {
  id: string;
  narration: string;
  prompt: string;
  scene: string;
  characters: string;
  /**
   * 本镜头选中的「人物原型」id。生成时按 id 取当前人物库里的外观描述（视频且绑定
   * 是 AutoDL 时还会带上参考图）；选中的原型被删除或停用时生成会报错，让人重新选。
   */
  characterIds?: string[];
  audioUrl?: string;
  duration?: number;
  visualUrl?: string;
  visualType: 'image' | 'video';
  generationId?: number;
}
export interface NarrativeProject {
  id: string;
  title: string;
  shots: NarrativeShot[];
  updatedAt: string;
}
export function narrativeTimeline(shots: NarrativeShot[]) {
  let cursor = 0;
  return shots.map(shot => {
    const start = cursor;
    cursor += shot.duration || 0;
    return { ...shot, start, end: cursor };
  });
}
export function narrativeSrt(shots: NarrativeShot[]) {
  const stamp = (seconds: number) => {
    const ms = Math.round(seconds * 1000);
    return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  return narrativeTimeline(shots).map((s, i) => `${i + 1}\n${stamp(s.start)} --> ${stamp(s.end)}\n${s.narration.replace(/\r?\n/g, ' ')}\n`).join('\n');
}
