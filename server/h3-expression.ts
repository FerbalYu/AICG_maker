/**
 * 两条公式，缺一不可：
 *
 * ① 面部情绪 = 嘴部状态 + 眼部状态 + 面部状态
 *    H3 这类视频模型对「AI 人物的表情」是欠拟合的。提示词只写「生气」「难过」
 *    这类笼统情绪词，出片往往是一个僵住的脸，或者一个与情绪无关的固定微笑——
 *    观众读脸靠的是可观察的肌肉状态（嘴唇、眼角、眉心），不是情绪标签本身。
 *    所以提示词必须把情绪拆成三个部位写出来，模型才有可演的东西。
 *
 * ② 情绪 = 表情动作 + 说话语气
 *    只把脸写细仍然不够：观众接收情绪有两条通道，一条是脸，一条是声音。脸要写成
 *    **动作**（嘴角抽了一下、眼皮垂下去），不是状态标签（她很难过）；人物开口的
 *    那一镜还要给**说话语气**（气息、力度、语速、停顿、尾音），挂在这一句台词上。
 *    两条通道缺一条，情绪就只剩一半——脸很委屈但语气平读，或者语气发抖但脸完全不动。
 *
 * 三道边界，否则会从「表情不够」变成另一种故障：
 * ① 只写这一镜真的看得见的部分——面部被遮挡、背对镜头、景别太远、情绪不承担戏时
 *    不硬塞表情；
 * ② 只展开剧本已有的情绪，不新增情绪转折、不新增剧情。镜内可以变化（先是 X，
 *    随后 Y），但不许凭空多一次心理活动；
 * ③ 语气只能演绎剧本已有的情绪与身份，不能改台词、不能与剧本写明的说话方式冲突，
 *    更不能塞进 <d> 块里（<d> 里只有原句）。
 *
 * 落点有两处，缺一不可：
 * - 分镜师（中文）：分镜表是写手的唯一底稿，而写手被禁止自己加「反应」，
 *   所以表情与语气必须先在分镜里成形；
 * - H3 写手（英文）：没有分镜时由写手直接写；有时分镜里漏了哪个部位，写手补齐，
 *   但不得推翻分镜已定的表情与语气。
 */

/** 公式本身，用于文档与提示词里点题。 */
export const H3_EXPRESSION_FORMULA = '面部情绪 = 嘴部状态 + 眼部状态 + 面部状态';

/** 第二条公式：情绪要同时给脸和声音。 */
export const H3_EMOTION_FORMULA = '情绪 = 表情动作 + 说话语气';

/** 分镜师用的中文规则。 */
export const H3_EXPRESSION_RULE_ZH = [
  `表情公式：${H3_EXPRESSION_FORMULA}。凡是这一镜里人物面部承担戏（面部可见、情绪是戏的一部分），不要只写「生气」「难过」「紧张」「开心」「惊讶」这类笼统情绪词，要落成三个可观察的状态：`,
  '- 嘴部状态：嘴唇微张或抿紧、嘴角上扬或下撇、牙齿露出、下颌绷紧、从嘴里呼气；说话时写嘴形怎么配合台词，不写「说着话」这种空话。',
  '- 眼部状态：眼睛睁大或眯起、眼睑下垂、目光落点（在看谁、看哪里）、眨眼、眼角湿润、瞳孔聚焦或失焦。',
  '- 面部状态：眉心皱起或眉毛挑起、颧骨收紧、法令纹加深、下颌线绷紧、太阳穴青筋、嘴角一侧抽动。',
  '只写这一镜真的看得见的部分：面部被遮挡、背对镜头、景别太远，或情绪不承担戏时，不硬塞表情。表情是这一镜的即时状态，可以在镜内变化（先是 X，随后 Y），但不得新增剧情事件或新的情绪转折。',
];

/** 分镜师：脸要写成动作。 */
export const H3_EXPRESSION_ACTION_RULE_ZH = [
  '表情要写成动作，不是标签：写「嘴角抽了一下」「眼皮慢慢垂下去」「眉头皱起又松开」，不写「她很难过」「他很生气」。动作有起止，可以在同一镜里接续（先是 X，随后 Y），也可以只写本镜结束时的那个动作。',
];

/** 分镜师：人物开口的那一镜要给说话语气。 */
export const H3_SPEECH_TONE_RULE_ZH = [
  '人物开口的那一镜，同时给说话语气：气息、力度、音量、语速、停顿、尾音、发紧或发哑这些能听见的属性，挂在这一句台词上写，不要另起一句形容。语气只能演绎剧本已有的情绪与身份，不能改台词内容，也不能与剧本写明的说话方式冲突（剧本写了轻声就别写成大吼）。不开口的人物不硬塞语气。',
];

/** 分镜师：母带歌的演唱语气由音频决定。 */
export const H3_SPEECH_TONE_SONG_NOTE_ZH = [
  '本片带母带歌：演唱的语气与口型跟随已有音频，不要另给语气，也不要写超出音频已定的口型。',
];

/** H3 写手用的英文规则。 */
export const H3_EXPRESSION_RULE_EN = [
  'Expression formula — facial emotion = mouth state + eye state + face state. Whenever a character\'s face carries the shot (the face is visible and the emotion does dramatic work), do not stop at a bare emotion label such as "angry", "sad", "nervous", "happy" or "surprised"; write the expression as three observable parts:',
  '- mouth state: lips parted or pressed together, the corner of the mouth raised or dropped, teeth showing, jaw clenched, breath leaving the mouth; while a character speaks, describe the mouth shape that matches the line instead of "speaking".',
  '- eye state: eyes widened or narrowed, lids lowered, the gaze target (who or what is being watched), a blink, wet rims, the focus shifting or holding.',
  '- face state: brow drawn together or lifted, cheekbones tightened, nasolabial folds deepening, jawline set, temple tendons showing, a one-sided muscle twitch.',
  'Write only what this shot can actually show: skip the formula when the face is covered, turned away, too small in frame, or the emotion is not load-bearing. An expression is the state of this shot and may shift inside it (first X, then Y), but never add a new story event or a new emotional turn.',
];

/** H3 写手：脸是动作。 */
export const H3_EXPRESSION_ACTION_RULE_EN = [
  'Expression is an action, not a label: write what the face does ("her mouth twitches once, the lids drop slowly"), not what the character feels ("she looks sad"). A facial action has a start and an end, so it can chain inside one shot (first X, then Y) or land only on its final state.',
];

/** H3 写手：情绪的另一半是语气。 */
export const H3_SPEECH_TONE_RULE_EN = [
  'Emotion = expression action + speaking tone. When a character speaks in this shot, the delivery carries half of the emotion: give the tone as audible attributes of that line — breath, force, volume, pace, hesitation, a held note, a tightened or hoarse voice — and put them in the shot prose right next to the line, never inside the <d> block, whose content stays exactly the supplied words. The tone may only perform the emotion and identity the script already states: it never changes the words, never contradicts a delivery the script states (if the script says a whisper, do not write a shout), and never adds a new beat. A silent character gets no invented tone, and an off-screen voiceover follows the delivery the source states with the mouth closed.',
];

/** H3 写手：母带歌的演唱语气由音频决定。 */
export const H3_SPEECH_TONE_SONG_NOTE_EN = [
  'This clip carries an existing master song: the singing delivery and the mouth movement follow the recorded audio, so do not invent a tone for the vocal line and do not describe mouth movement beyond what the audio already fixes.',
];

/**
 * 有分镜底稿时，写手只能补齐分镜漏掉的部位，不能推翻分镜已定的表情与语气。
 */
export const H3_EXPRESSION_PLAN_NOTE_EN = 'When an approved shot plan is supplied, keep the expression states and the speaking delivery the plan already fixed and only complete what it left out; the plan outranks your own staging, and a completed expression never becomes a bare emotion label.';

/**
 * 格式修复是改格式，不是改表演：嘴、眼、面三处的状态与这句话的语气都属于内容，
 * 必须原样留着。
 */
export const H3_EXPRESSION_REPAIR_NOTE_EN = 'Keep every character\'s expression exactly as written: the mouth, eye and face states are content, not decoration — never collapse them back into a bare emotion label, and never invent an expression the source prompt does not contain. The speaking delivery attached to a line (tone, breath, pace) is content too: keep it, and never move or add spoken words inside the <d> block.';
