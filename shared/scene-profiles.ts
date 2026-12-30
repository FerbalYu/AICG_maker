export interface SceneProfile {
  id: string;
  name: string;
  description: string;
  /** 用户上传或挑选的场景图：氛围与配色参考。 */
  imageUrl?: string;
  /**
   * 五区场景模型图（等距全景 / 顶视平面 / 主立面 / 两个剖面 / 可动件表）。
   * 它给的是尺度、机位点、材质分区与可动件，不是又一张氛围图；
   * 与人物原型的 turnaroundImageUrl 同构：原图保留，模型图另存。
   */
  modelImageUrl?: string;
  createdAt: string;
  updatedAt: string;
}
export interface SceneProfileInput {
  name: string;
  description: string;
  imageUrl?: string;
  modelImageUrl?: string;
}
/** 视频任务快照只带氛围图：多视图模型图直接当首帧会污染画面。 */
export type SceneSnapshot = Pick<SceneProfile, 'id' | 'name' | 'description' | 'imageUrl' | 'updatedAt'>;
