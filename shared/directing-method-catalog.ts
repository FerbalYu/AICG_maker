export const DIRECTING_METHOD_STRENGTHS = ['light', 'medium', 'strong'] as const;

export type DirectingMethodStrength = (typeof DIRECTING_METHOD_STRENGTHS)[number];

export const DIRECTING_METHOD_CATALOG = [
  {
    label: '武侠 / 功夫',
    options: [
      { preset: 'king_hu', label: '胡金铨', summary: '小幅静候—大幅一击、骤发骤停、风叶布影点睛' },
      { preset: 'chang_cheh', label: '张彻', summary: '大开大合、沉重中速推进、冲击回弹与硬质飞屑' },
      { preset: 'lau_kar_leung', label: '刘家良', summary: '完整舒展、节拍分明、真实接触与材质反馈' },
      { preset: 'ching_siu_tung', label: '程小东', summary: '超大纵跃弧线、轻快悬落、风纱雾尘流动' },
      { preset: 'yuen_woo_ping', label: '袁和平', summary: '幅度弹性变化、试探后快反、击点与环境连锁' },
      { preset: 'kenji_tanigaki', label: '谷垣健治', summary: '紧凑至中幅、真实高速连击、贴身冲击与追身运镜' },
      { preset: 'tsui_hark', label: '徐克', summary: '大幅斜向爆发、短促高速、甩镜风压与前景飞掠' },
      { preset: 'lu_yang', label: '路阳', summary: '中大幅战术动作、高速推进、雨尘火花等实景反馈' },
    ],
  },
  {
    label: '东方史诗 / 战争',
    options: [
      { preset: 'akira_kurosawa', label: '黑泽明', summary: '群像阵势、天气入戏、轴线清晰与史诗性运动' },
      { preset: 'mizoguchi', label: '沟口健二', summary: '一场一镜、横向卷轴移动、门框层叠、远观命运' },
      { preset: 'zhang_yimou', label: '张艺谋', summary: '色彩秩序、仪式化群阵、几何构图与情绪性奇观' },
      { preset: 'ang_lee', label: '李安', summary: '克制情感、礼法压力、身体细节与含蓄释放' },
      { preset: 'jiang_wen', label: '姜文', summary: '权力话术、群像角力、张扬视点与真假交错' },
    ],
  },
  {
    label: '科幻 / 奇观',
    options: [
      { preset: 'james_cameron', label: '詹姆斯·卡梅隆', summary: '技术因果、沉浸世界、清晰危机升级与情感驱动奇观' },
      { preset: 'ridley_scott', label: '雷德利·斯科特', summary: '宏大工业空间、环境压迫、质感光源与孤独尺度' },
      { preset: 'paul_verhoeven', label: '保罗·范霍文', summary: '制度反讽、宣传媒介插入、肉身后果与黑色奇观' },
      { preset: 'tarkovsky', label: '塔可夫斯基', summary: '长镜静水、风雨入画、低饱和灰调、记忆诗性' },
      { preset: 'denis_villeneuve', label: '丹尼斯·维伦纽瓦', summary: '宏观尺度、缓慢压迫、极简构图与低频声场' },
      { preset: 'george_miller', label: '乔治·米勒', summary: '中心可读动作、速度递进、机械因果与连续追逐节奏' },
      { preset: 'frant_gwo', label: '郭帆', summary: '工业科幻、团队任务、工程因果与灾难尺度' },
    ],
  },
  {
    label: '奇幻 / 冒险',
    options: [
      { preset: 'steven_spielberg', label: '史蒂文·斯皮尔伯格', summary: '主观发现、敬畏递进、家庭情感与清晰冒险调度' },
      { preset: 'peter_jackson', label: '彼得·杰克逊', summary: '旅程推进、阵营空间、宏微尺度切换与史诗高潮' },
      { preset: 'guillermo_del_toro', label: '吉尔莫·德尔·托罗', summary: '怪诞童话、触感生物、暖冷世界与怜悯视角' },
      { preset: 'tim_burton', label: '蒂姆·伯顿', summary: '哥特轮廓、童话怪诞、孤独角色与舞台化空间' },
      { preset: 'wes_anderson', label: '韦斯·安德森', summary: '强制对称、糖果撞色、横移跟拍、图解式分幕' },
      { preset: 'wuershan', label: '乌尔善', summary: '东方神话、仪式空间、阵营奇观与史诗动作调度' },
    ],
  },
  {
    label: '悬疑 / 心理',
    options: [
      { preset: 'alfred_hitchcock', label: '阿尔弗雷德·希区柯克', summary: '信息差、主观窥视、道具伏笔与延迟揭示' },
      { preset: 'david_fincher', label: '大卫·芬奇', summary: '精密程序、冷静观察、暗部控制与心理压迫' },
      { preset: 'christopher_nolan', label: '克里斯托弗·诺兰', summary: '并行时序、目标倒计时、尺度交叉与因果拼合' },
      { preset: 'stanley_kubrick', label: '斯坦利·库布里克', summary: '中轴构图、冷静凝视、仪式化调度与声画反讽' },
      { preset: 'park_chan_wook', label: '朴赞郁', summary: '欲望控制、空间对称、物件隐喻与优雅突变' },
      { preset: 'bong_joon_ho', label: '奉俊昊', summary: '类型转调、阶层空间、群体反应与黑色幽默节拍' },
    ],
  },
  {
    label: '恐怖 / 灵异',
    options: [
      { preset: 'pang_brothers', label: '彭氏兄弟（彭顺、彭发）', summary: '都市灵异、异常视点、声画错位与突然显形' },
      { preset: 'james_wan', label: '温子仁', summary: '空间侦察、长镜预警、负空间威胁与精准惊吓落点' },
      { preset: 'kiyoshi_kurosawa', label: '黑泽清', summary: '日常异化、空旷构图、远处异常与持续不安' },
      { preset: 'ari_aster', label: '阿里·艾斯特', summary: '仪式秩序、家庭裂痕、明亮恐怖与缓慢心理崩解' },
      { preset: 'jordan_peele', label: '乔丹·皮尔', summary: '社会隐喻、视线权力、日常反差与悬念回收' },
      { preset: 'sam_raimi', label: '山姆·雷米', summary: '主观冲击、狂躁运镜、恐怖喜剧转调与身体性反应' },
    ],
  },
  {
    label: '都市 / 情绪 / 犯罪',
    options: [
      { preset: 'wong_kar_wai', label: '王家卫', summary: '碎片化记忆、主观时间、情感留白与亲密偏置镜头' },
      { preset: 'john_woo', label: '吴宇森', summary: '双线意图、仪式化静止、加速爆发与决定性慢动作' },
      { preset: 'johnnie_to', label: '杜琪峰', summary: '空间博弈、群像走位、程序化等待与突然释放' },
      { preset: 'quentin_tarantino', label: '昆汀·塔伦蒂诺', summary: '非线性章节、对白蓄压、类型拼贴与骤然暴力' },
      { preset: 'kitano', label: '北野武', summary: '静止凝视、瞬间暴力、湛蓝海色、冷面间隙' },
      { preset: 'koreeda', label: '是枝裕和', summary: '自然光居家、浅景日常、餐桌群像、克制哀伤' },
      { preset: 'ozu', label: '小津安二郎', summary: '低机位固定、正面对坐构图、空镜枕镜头、日常静观与留白' },
      { preset: 'leone', label: '莱昂内', summary: '眼部大特写、宽画幅对峙、时间拉伸、苍茫远景' },
      { preset: 'ning_hao', label: '宁浩', summary: '多线误会、小人物困局、道具因果与黑色喜剧节拍' },
      { preset: 'cao_baoping', label: '曹保平', summary: '现实犯罪、道德压力、环境躁感与人物失控边缘' },
      { preset: 'jia_zhangke', label: '贾樟柯', summary: '社会观察、空间变迁、日常长镜与时代痕迹' },
      { preset: 'bi_gan', label: '毕赣', summary: '梦境时间、记忆回环、漂移长镜与诗性空间' },
      { preset: 'lou_ye', label: '娄烨', summary: '手持亲密、情绪震荡、城市身体与关系不稳定' },
    ],
  },
] as const;

export type ActiveDirectingMethodPreset =
  (typeof DIRECTING_METHOD_CATALOG)[number]['options'][number]['preset'];
export type DirectingMethodPreset = 'none' | ActiveDirectingMethodPreset;

export const DIRECTING_METHOD_PRESETS: readonly DirectingMethodPreset[] = [
  'none',
  ...DIRECTING_METHOD_CATALOG.flatMap((group) => group.options.map((option) => option.preset)),
];

export const DIRECTING_METHOD_LABELS = Object.fromEntries([
  ['none', '关闭'],
  ...DIRECTING_METHOD_CATALOG.flatMap((group) =>
    group.options.map((option) => [option.preset, option.label] as const),
  ),
]) as Record<DirectingMethodPreset, string>;

export const DIRECTING_METHOD_SUMMARIES = Object.fromEntries([
  ['none', '不加入额外导演方法'],
  ...DIRECTING_METHOD_CATALOG.flatMap((group) =>
    group.options.map((option) => [option.preset, option.summary] as const),
  ),
]) as Record<DirectingMethodPreset, string>;
