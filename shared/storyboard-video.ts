export const STORYBOARD_VIDEO_TARGETS = {
  actor_a: '角色 A', actor_b: '角色 B', scene: '场景', style: '画风 / 色材',
} as const;
export type StoryboardVideoTarget = keyof typeof STORYBOARD_VIDEO_TARGETS;
export interface StoryboardVideoBinding { image: number; target: StoryboardVideoTarget }
export interface StoryboardVideoInput {
  video_url: string;
  start_seconds: number;
  end_seconds: number;
  duration_seconds: number;
  aspect_ratio: string;
  image_urls: string[];
  bindings: StoryboardVideoBinding[];
  instruction?: string;
}
export interface StoryboardVideoAnalysis {
  id: number;
  input: StoryboardVideoInput;
  understanding: {
    analysisStatus: 'COMPLETE' | 'PARTIAL' | 'BLOCKED';
    restatement: string;
    narrative: string;
    retentionTargets: string[];
    keyQuestions: string[];
    uncertainties: string[];
    audioNote: string;
    shots: { index: number; startSeconds: number; endSeconds: number; summary: string; boundary: 'certain' | 'uncertain' }[];
  };
  frames: { index: number; ptsSeconds: number; url: string }[];
}
