export interface CharacterProfile {
  id: string;
  name: string;
  description: string;
  /**
   * 用户自己补写的描述（建档时的自定义描述，或手改保存的那段文字）。
   * 与 `description` 分开存：`description` 可能是分析模型看图写的，实测不准（#1019 把肩头四角星写成蝴蝶），
   * 三视图只把这段人写的文字放进提示词，模型写的描述留给人物库阅读与 Chat 参考。
   */
  customDescription?: string;
  imageUrl?: string;
  /**
   * 同一角色的全部参考图（最多 6 张，按用户选择顺序）。第 1 张是主视角，与 `imageUrl` 相同。
   *
   * 多张图片不再拼成一张网格：拼图会把每张照片缩进 768×1024 单元格再排版，
   * 下游模型拿到的是一张低分辨率排版图，人物长相与衣物细节都会走样。分开存之后，
   * 每张照片按原分辨率各自发给模型。
   */
  imageUrls?: string[];
  /** 三视图专用头肩身份参考；缺省用 imageUrl，不参与下游视频素材编号。 */
  turnaroundImageUrl?: string;
  audioUrl?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}
export type CharacterSnapshot = Pick<CharacterProfile, 'id' | 'name' | 'description' | 'imageUrl' | 'imageUrls' | 'audioUrl' | 'updatedAt'>;
export interface CharacterBinding { id: string; name: string; imageNumber?: number; /** 该人物的全部参考图编号（主视角在前）；只有一张时与 imageNumber 相同。 */ imageNumbers?: number[]; audioNumber?: number }
export interface CharacterProfileInput { name: string; description: string; customDescription?: string; imageUrl?: string; imageUrls?: string[]; turnaroundImageUrl?: string; audioUrl?: string; archived?: boolean }
/** 一个人物的全部参考图：多图档案用 imageUrls，老档案只有 imageUrl。 */
export function characterImageUrls(character: { imageUrl?: string; imageUrls?: string[] }): string[] {
  const urls = (character.imageUrls || []).filter(Boolean);
  if (urls.length) return [...new Set(urls)];
  return character.imageUrl ? [character.imageUrl] : [];
}
/** 绑定里这个人物占用的全部图片编号。 */
export function characterPictureNumbers(binding: { imageNumber?: number; imageNumbers?: number[] }): number[] {
  if (binding.imageNumbers?.length) return binding.imageNumbers;
  return binding.imageNumber ? [binding.imageNumber] : [];
}
export function characterReferenceError(characters: CharacterSnapshot[], images: string[] = [], audios: string[] = [], imageLimit = 9): string {
  if (characters.length > 9) return '每次最多选择 9 个人物原型';
  if (new Set([...images, ...characters.flatMap(characterImageUrls)]).size > imageLimit) return `人物与已有参考图合计最多 ${imageLimit} 张；长视频需为实际末帧及同场景锚点预留 2 个图片位置`;
  if (new Set([...audios, ...characters.flatMap(character => character.audioUrl ? [character.audioUrl] : [])]).size > 3) return '人物声音与已有参考音频合计最多 3 个，请减少声音样本';
  return '';
}
export function characterUsesCantonese(character: Pick<CharacterSnapshot, 'name' | 'description'>): boolean {
  return /粤港澳|粵港澳|广东|廣東|广州|廣州|佛山|香港|澳门|澳門|粤语|粵語|Cantonese|Guangdong|Hong Kong|Macau|Macao/i.test(`${character.name} ${character.description}`);
}
/** Picture and Audio indices are independent and follow the actual outgoing arrays. */
export function compileCharacterReferences(characters: CharacterSnapshot[], images: string[] = [], audios: string[] = [], options: { biography?: boolean; includeAudio?: boolean } = {}) {
  if (options.includeAudio === false) characters = characters.map(({ audioUrl: _audioUrl, ...character }) => character);
  const error = characterReferenceError(characters, images, audios);
  if (error) throw new Error(error);
  const imageUrls = [...new Set([...images, ...characters.flatMap(characterImageUrls)])];
  const audioUrls = [...new Set([...audios, ...characters.flatMap(character => character.audioUrl ? [character.audioUrl] : [])])];
  const bindings: CharacterBinding[] = characters.map(character => {
    const numbers = characterImageUrls(character).map(url => imageUrls.indexOf(url) + 1).filter(number => number > 0);
    return {
      id: character.id,
      name: character.name,
      ...(numbers.length ? { imageNumber: numbers[0] } : {}),
      ...(numbers.length > 1 ? { imageNumbers: numbers } : {}),
      ...(character.audioUrl ? { audioNumber: audioUrls.indexOf(character.audioUrl) + 1 } : {}),
    };
  });
  const directive = characters.length ? '\n\n人物原型与本次素材对应关系（以此处实际编号为准）：\n' + characters.map((character, index) => {
    const binding = bindings[index];
    const pictureTags = characterPictureNumbers(binding).map(number => `<Picture ${number}>`);
    const mapping = [
      pictureTags.length ? `${pictureTags.join('、')} 只提供人物身份、面部、发型、体型与指定服装，不沿用原图背景、地点、构图或姿态` : '',
      binding.audioNumber ? `<Audio ${binding.audioNumber}> 仅参考该人物的音色、语感与说话方式；该人物实际说话或歌唱时使用稳定的 (S1)、(S2) 等说话人编号，并在对应镜头中将该编号明确关联到此声音参考，跨镜头不换人、不换声音；不复制样本台词、背景音或音乐` : options.includeAudio === false ? '' : '没有声音样本，不声称已固定该人物音色',
    ].filter(Boolean).join('；');
    // 有参考图的人物，身份由图片承担：正文再抄一遍小传，模型就会照着文字重建长相而不是照图，
    // 同一段人物设定也因此在 prompt 里出现两三次。没有图的人物才必须靠文字描述。
    const biography = options.biography === false && pictureTags.length ? '' : `${character.description}；`;
    return `人物“${character.name}”：${biography}${mapping}。`;
  }).join('\n') + '\n参考图里的多个视角表示同一个人，同一个人的多张照片也表示同一个人，不把拼图排版、背景或水印渲染进正片。参考素材只约束其对应人物的身份与声音；出场人物、动作、场景与声音以本段剧本为准。' : '';
  return { imageUrls, audioUrls, bindings, directive };
}
/** 自动角色名不能退化为年龄、性别或外貌标签；手填名称不受此限制。 */
export function isGenericCharacterName(name: string): boolean {
  return /(?:女性|男性|女子|男子|女人|男人|女孩|男孩|少女|少年|年轻人|人物|角色|主角)$|^(?:女|男|人)$|(?:^|\s)(?:woman|man|girl|boy|female|male|person|character)$/i.test(name.trim());
}

/**
 * 名字不由模型起：模型只负责描述外观，名字由本地姓名库（randomCharacterName）生成或由用户指定。
 * 以前让模型起名，它偏爱 Sena/Vera/Sable，库里堆出 Sena 2…18；改成「模型留空、本地随机」后这条规则和排除清单都不再需要。
 */
const CHARACTER_NAME_RULE = '不要给角色起名字，也不要在 description 里写“名叫……”“创作名……”之类的内容；名字由系统另行生成。主体不是人时（猫狗等动物、怪物、机器人、玩偶）同样不要起名，直接按物种或形态描述。';

/**
 * 名字查重的归一化：忽略大小写、首尾与中间多余空白。中英文同等对待，
 * 因为提示词里「人物“小满”」和「人物“Naomi”」是同一种引用方式。
 */
function normalizeCharacterName(name: string) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function characterNameTaken(name: string, existingNames: Iterable<string>): boolean {
  const key = normalizeCharacterName(name);
  if (!key) return false;
  for (const existing of existingNames) if (normalizeCharacterName(existing) === key) return true;
  return false;
}

export type CharacterNameStyle = 'mixed' | 'chinese' | 'japanese' | 'western';

/**
 * 本地姓名生成器：新建人物时一键填名、自动建档撞名时换名，都从这里取。
 *
 * 为什么不交给模型：模型挑名字的偏好很重，库里 Sena/Vera/Sable/Sora 各堆了十几个——
 * 提示词给排除清单也挡不住它挑回同一个。本地按「姓 × 名」组合，零成本、确定性，
 * 组合数上万，还能精确避开所有已用名。
 *
 * 三种风格对应库里已有的三种写法：
 * - chinese：姓 + 1–3 字名（「周筠」「林晓薇」「柳如烟」），复姓约一成（「慕容雪见」）；
 * - japanese：日文汉字姓 + 名，用空格分开（与库里「山田玲奈」并存，这里统一带空格）；
 * - western：名 + 姓，首字母大写（与库里「Naomi Clarke」一致）。
 */
const CHINESE_SURNAMES = ['林', '沈', '顾', '陆', '江', '苏', '周', '许', '陈', '宋', '叶', '温', '谢', '秦', '裴', '萧', '纪', '闻', '季', '晏', '岑', '程', '夏', '白', '方', '韩', '孟', '邵', '柳', '唐', '段', '黎', '贺', '蒋', '陶', '严', '薛', '洛', '池', '宁', '安', '齐', '康', '岳', '乔', '谷', '庄', '阮', '简', '卓', '关', '蓝', '冷', '凌', '云', '容', '水', '牧', '甄', '燕', '尚', '艾', '向', '古', '易', '耿', '文', '东', '蔚', '越', '隆', '聂', '辛', '曾', '沙', '丰', '游', '权', '盖', '桓'];
const CHINESE_COMPOUND_SURNAMES = ['欧阳', '司马', '上官', '慕容', '东方', '独孤', '南宫', '夏侯', '诸葛', '尉迟', '公孙', '令狐', '宇文', '长孙', '轩辕', '司徒', '司空', '皇甫', '端木', '百里'];

/**
 * 单字名用字（约 100）：以库里 73 个真实中文名的高频字为依据（屿、澈、筠、岚、棠、澄、凛、汐、锦、绮、栀、珂、璇、绾、沁、朔、曦、馨、予、月、禾、霓、澜、绯），
 * 加常见单字名用字。生僻姓、数字、虚词、动作词一律不要——组合出来要像个人名。
 */
const CHINESE_GIVEN_SINGLE = ['屿', '澈', '筠', '岚', '棠', '澄', '凛', '汐', '锦', '绮', '栀', '珂', '璇', '绾', '沁', '朔', '曦', '馨', '予', '月', '禾', '霓', '澜', '绯', '瑾', '昭', '煜', '翊', '翎', '舒', '蔚', '晏', '弦', '臻', '舟', '钧', '恒', '远', '衡', '逸', '清', '和', '雅', '修', '承', '维', '慈', '航', '苇', '茗', '莱', '丹', '素', '皓', '玄', '墨', '碧', '青', '辰', '羽', '歌', '吟', '安', '宁', '乐', '康', '平', '瑞', '婉', '静', '娴', '慧', '敏', '颖', '灵', '韵', '朴', '谦', '仁', '礼', '勇', '浩', '宇', '轩', '扬', '飞', '翔', '腾', '朗', '明', '亮', '辉', '耀', '灿', '炜', '烨', '熠', '霞', '雯', '紫', '蓝', '洁', '渊', '心', '思', '怀', '念', '悠', '怡', '悦', '欣', '喜', '柔', '翰', '立', '岳', '峰', '岩', '松', '柏', '桐', '槐', '枫', '桂', '兰', '梅', '荷', '菊', '苗', '芸', '芝', '芷', '芹', '苏', '蓉', '莹', '玉', '珍', '珠', '琳', '琅', '瑶', '璧', '春', '秋', '晓', '昀', '星', '曜', '光', '晨', '泉', '溪', '雪'];

/** 双字名前字：意象 / 时令 / 情性 / 品格，能组出「晓薇、如烟、雨欣、佳宜、知夏、听澜」。 */
const CHINESE_GIVEN_HEAD = ['晓', '如', '雨', '佳', '知', '听', '望', '云', '见', '枕', '温', '以', '鹿', '雾', '寒', '青', '沐', '南', '松', '半', '竹', '鹤', '照', '初', '向', '夏', '谷', '疏', '白', '拂', '星', '远', '长', '怀', '栖', '念', '若', '予', '清', '明', '静', '嘉', '思', '语', '诗', '慕', '可', '亦', '景', '月', '安', '宁', '和', '雅', '文', '修', '承', '秉', '维', '凌', '梦', '采', '归', '迟', '逸', '卓', '慧', '敏', '舒', '奕', '君', '子', '正', '心', '承', '光', '天', '日', '晨', '春', '秋', '冬', '雪', '风', '云', '海', '山', '川', '江', '河', '湖', '林', '森'];
/** 双字名后字：雅致收尾（花草、天象、山水、性情、品格）。 */
const CHINESE_GIVEN_TAIL = ['薇', '烟', '欣', '宜', '夏', '澜', '舒', '月', '宁', '枝', '禾', '野', '影', '露', '山', '歌', '雪', '晚', '雨', '川', '洲', '林', '森', '枫', '桐', '槿', '棠', '荷', '菱', '芷', '芸', '萱', '苇', '茗', '蓉', '葵', '苏', '蓝', '丹', '朱', '绯', '素', '皓', '皎', '玄', '墨', '黛', '碧', '翠', '青', '苍', '辰', '羽', '安', '乐', '康', '祥', '瑞', '柔', '婉', '静', '娴', '慧', '敏', '颖', '灵', '韵', '清', '谦', '仁', '礼', '恒', '浩', '瀚', '宇', '轩', '扬', '飞', '翔', '逸', '远', '朗', '明', '亮', '辉', '耀', '灿', '炜', '烨', '熠', '彩', '虹', '霞', '雯', '锦', '绣', '绮', '绫', '绢', '纱', '紫', '绿', '洁', '澄', '澈', '湛', '渊', '心', '华', '裕', '雅', '闲', '悠', '怡', '悦', '欢', '绒'];

/** 三字名前缀：只用「阿/小/子/若/念/亦」，组出「林小满」「沈念安」这类真实昵称式名字。 */
const CHINESE_GIVEN_PREFIX = ['小', '子', '若', '念', '亦', '知', '慕', '予'];

const JAPANESE_SURNAMES = ['佐藤', '鈴木', '高橋', '田中', '渡辺', '伊藤', '山本', '中村', '小林', '加藤', '吉田', '山田', '佐々木', '山口', '松本', '井上', '木村', '林', '斎藤', '清水', '山崎', '森', '阿部', '池田', '橋本', '石川', '山下', '中島', '石井', '小川', '前田', '岡田', '長谷川', '藤田', '後藤', '近藤', '村上', '遠藤', '青木', '坂本', '福田', '太田', '西村', '藤井', '金子', '岡本', '藤原', '三浦', '中野', '松田', '原田', '和田', '中井', '中山', '石田', '森田', '上田', '原', '酒井', '工藤', '横山', '宮崎', '吉川', '宮本', '内田', '高木', '安藤', '丸山', '今井', '大野', '高野', '村田', '竹内', '星野', '月見', '霧島', '雪村', '氷川', '風間', '早乙女', '如月', '時任', '神谷', '月城', '花園', '一之瀬', '綾小路'];
/** 日系名只用汉字（与库里「山田玲奈」一致）；平假名留给用户手填，避免一个库里混三种写法。 */
const JAPANESE_GIVEN = ['結衣', '陽菜', '凛', '葵', '結菜', '楓', '玲奈', '咲', '千夏', '美月', '愛子', '雪乃', '詩織', '真由', '由紀', '香織', '絵美', '明菜', '恵', '舞', '奏', '琴', '渚', '栞', '澪', '瑠夏', '花音', '桜', '美優', '七海', '真琴', '紗英', '杏奈', '綾香', '美和', '日向', '千佳', '紅葉', '早紀', '麻美', '由香', '美里', '夏希', '紫乃', '詩音', '結愛', '莉子', '愛理', '美羽', '心春', '千紗', '鈴', '芽衣', '月菜', '星奈', '美紀', '奈々', '智子', '直美', '理沙', '幸子', '裕子', '朋子', '純子', '里沙', '蓮', '湊', '樹', '大翔', '悠真', '陽斗', '旬', '新', '徹', '学', '毅', '大和', '武', '亮', '司', '健', '宏', '博', '隆', '浩', '孝', '信', '義', '仁', '礼', '智', '貴', '秀', '英', '勝', '達', '俊', '彦', '拓海', '海斗', '太郎', '雄介', '大介', '亮介', '健介', '慎之', '康之', '竜也', '斗翔', '翔真', '真司', '真吾', '吾郎', '隼人', '大我', '颯', '壮真', '蒼真', '遥斗', '遼', '隼', '結人', '光太郎', '光希', '光輝', '光司', '太陽', '陽翔', '蒼', '悠斗', '颯太', '奏太', '悠人', '健太', '翔太', '大輔', '一郎'];

const WESTERN_GIVEN = ['Iris', 'Wren', 'Liora', 'Talia', 'Maren', 'Suki', 'Sloane', 'Vesper', 'Lyra', 'Rhea', 'Elsie', 'Mattie', 'Yara', 'Dalia', 'Romy', 'Inez', 'Nell', 'Kade', 'Lira', 'Pia', 'Ayu', 'Sai', 'Jing', 'Heng', 'Nuo', 'Yin', 'Jun', 'Shen', 'Xin', 'Hana', 'Ama', 'Nika', 'Nara', 'Kaya', 'Mist', 'Vivi', 'Luna', 'Aria', 'Eira', 'Zuri', 'Zara', 'Nia', 'Runa', 'Sari', 'Ruri', 'Lita', 'Kira', 'Noah', 'Kyle', 'Emma', 'Olivia', 'Lancelot', 'Vesna', 'Hannelore', 'Gertrud', 'Selina', 'Maxin', 'Beto', 'Lian', 'Sia', 'Minji', 'Dari', 'Priya', 'Ananya', 'Ravi', 'Amara', 'Kofi', 'Sipho', 'Thandi', 'Naomi', 'Sol', 'Mira', 'Milo', 'Finn', 'Jude', 'Rhys', 'Sienna', 'Aurora', 'Clara', 'Nora', 'Elena', 'Lena', 'Mara', 'Sasha', 'Vera', 'Ivy', 'June', 'Lily', 'Mae', 'Nina', 'Opal', 'Pearl', 'Quinn', 'Rose', 'Sage', 'Tess', 'Uma', 'Vale', 'Willa', 'Xena', 'Yvette', 'Zelda', 'Ada', 'Ben', 'Cal', 'Dex', 'Eli', 'Felix', 'Gus', 'Hugo', 'Ian', 'Jack', 'Kai', 'Liam', 'Max', 'Ned', 'Oscar', 'Pete', 'Rex', 'Sam', 'Tom', 'Umar', 'Vic', 'Walt', 'Xavier', 'Yuri', 'Zane', 'Marcus', 'Silas', 'Thea', 'Juniper', 'Cora', 'Delia', 'Esther', 'Flora', 'Greta', 'Helena', 'Imogen', 'Josie', 'Mabel', 'Pippa', 'Rosa', 'Sadie', 'Tilly', 'Una', 'Xia', 'Zoe', 'Alden', 'Bram', 'Caleb', 'Damien', 'Ezra', 'Flynn', 'Gideon', 'Hale', 'Isaac', 'Jasper', 'Kian', 'Lucas', 'Miles', 'Nolan', 'Owen', 'Pax', 'Theo', 'Ulric', 'Vaughn', 'Wes', 'Xander', 'Yael', 'Zeke'];
const WESTERN_SURNAMES = ['Clarke', 'Jones', 'Smith', 'Brown', 'Wilson', 'Taylor', 'Anderson', 'Thomas', 'Moore', 'Jackson', 'White', 'Harris', 'Martin', 'Thompson', 'Robinson', 'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Hill', 'Campbell', 'Mitchell', 'Roberts', 'Carter', 'Phillips', 'Evans', 'Turner', 'Parker', 'Collins', 'Edwards', 'Stewart', 'Morris', 'Murphy', 'Cook', 'Rogers', 'Peterson', 'Cooper', 'Reed', 'Bailey', 'Bell', 'Gordon', 'Ward', 'Cox', 'Diaz', 'Richardson', 'Wood', 'Watson', 'Brooks', 'Bennett', 'Gray', 'James', 'Hughes', 'Price', 'Sanders', 'Ross', 'Foster', 'Powell', 'Barnes', 'Henderson', 'Coleman', 'Jenkins', 'Perry', 'Long', 'Patterson', 'Flores', 'Washington', 'Butler', 'Simmons', 'Gonzales', 'Bryant', 'Alexander', 'Russell', 'Griffin', 'Hayes', 'Mercer', 'Sinclair', 'Keller', 'Locke', 'Marsh', 'Reyes', 'Santos', 'Varga', 'Weber', 'Ashford', 'Blackwood', 'Calloway', 'Everly', 'Fairfax', 'Galloway', 'Hawthorne', 'Kingsley', 'Larkspur', 'Monroe', 'North', 'Oakes', 'Prescott', 'Radcliffe', 'Sterling', 'Thorne', 'Underwood', 'Vance', 'Whitaker', 'Wynn', 'Yorke'];
/** `random` 契约与 Math.random 一致：返回 [0,1)。越界或 NaN 时退回 0，保证永远取到合法下标。 */
function pick<T>(list: T[], random: () => number): T {
  const value = random();
  const ratio = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999) : 0;
  return list[Math.floor(ratio * list.length) % list.length];
}

/**
 * 中文：姓（单姓 88% / 复姓 12%）+ 名 1–3 字（30% / 50% / 20%）。
 * - 1 字：「陈屿」「许澈」；
 * - 2 字：前字 × 后字：「林晓薇」「柳如烟」；
 * - 3 字：复姓 + 单字「慕容雪」，或 单姓 + 前缀 + 单字「林小满」「沈念安」。
 */
function composeChineseName(random: () => number): string {
  const compound = random() < 0.12;
  const surname = compound ? pick(CHINESE_COMPOUND_SURNAMES, random) : pick(CHINESE_SURNAMES, random);
  const roll = random();
  if (roll < 0.3 || (roll >= 0.8 && compound)) return surname + pick(CHINESE_GIVEN_SINGLE, random);
  const two = pick(CHINESE_GIVEN_HEAD, random) + pick(CHINESE_GIVEN_TAIL, random);
  if (roll < 0.8) return surname + two;
  return surname + pick(CHINESE_GIVEN_PREFIX, random) + pick(CHINESE_GIVEN_SINGLE, random);
}

function composeJapaneseName(random: () => number): string {
  return `${pick(JAPANESE_SURNAMES, random)} ${pick(JAPANESE_GIVEN, random)}`;
}

function composeWesternName(random: () => number): string {
  return `${pick(WESTERN_GIVEN, random)} ${pick(WESTERN_SURNAMES, random)}`;
}

const COMPOSERS: Record<Exclude<CharacterNameStyle, 'mixed'>, (random: () => number) => string> = { chinese: composeChineseName, japanese: composeJapaneseName, western: composeWesternName };

/**
 * 随机取一个库里没用过的「姓 + 名」。
 * `random` 可注入以便测试；默认用 Math.random。
 * 组合是随机生成的，所以不像固定池那样会被用光；连续 50 次都撞上已用名才放弃返回空串。
 */
export function randomCharacterName(existingNames: Iterable<string>, random: () => number = Math.random, style: CharacterNameStyle = 'mixed'): string {
  const taken = new Set([...existingNames].map(normalizeCharacterName));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const chosen = style === 'mixed' ? pick<Exclude<CharacterNameStyle, 'mixed'>>(['chinese', 'japanese', 'western'], random) : style;
    const name = COMPOSERS[chosen](random);
    if (!taken.has(normalizeCharacterName(name))) return name;
  }
  return '';
}

/** 库里哪种风格占多数：自动建档撞名换名时沿用同一风格，不让一个全是中文名的库突然冒出「Iris Wren」。 */
export function dominantCharacterNameStyle(existingNames: Iterable<string>): Exclude<CharacterNameStyle, 'mixed'> {
  const counts = { chinese: 0, japanese: 0, western: 0 };
  for (const raw of existingNames) {
    const name = String(raw || '').trim();
    if (/^[A-Za-z][A-Za-z -]*$/.test(name)) counts.western += 1;
    else if (/^[\u4e00-\u9fff·\s]+$/.test(name)) {
      // 日文汉字姓（佐藤/鈴木/月見…）与中文姓不重叠，用「姓 与 名之间有空格」或已知日系姓区分。
      const surname = name.split(/[\s·]/)[0];
      counts[JAPANESE_SURNAMES.includes(surname) ? 'japanese' : 'chinese'] += 1;
    }
  }
  const entries = Object.entries(counts) as [Exclude<CharacterNameStyle, 'mixed'>, number][];
  return entries.sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * 自动起名撞车时的改名。
 *
 * 给定名字与人物库撞车时的改名。建档路径已改为「名字一律由 randomCharacterName 生成、
 * 天然避开已用名」，这个函数只保留给手动改名等「用户给的名字撞库」场景：
 * 直接按库里主流风格生成一个没用过的「姓 + 名」，极端情况下连续撞名才退回「小满 2」式序号。
 */
export function uniqueCharacterName(name: string, existingNames: Iterable<string>): string {
  const base = String(name || '').trim().slice(0, 76);
  const taken = new Set([...existingNames].map(normalizeCharacterName));
  if (!taken.has(normalizeCharacterName(base))) return base;
  const replacement = randomCharacterName(existingNames, Math.random, dominantCharacterNameStyle(existingNames));
  if (replacement) return replacement;
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`;
    if (!taken.has(normalizeCharacterName(candidate))) return candidate;
  }
}

/**
 * 身体与服装的观察口径。人物建档（图片/视频分析）与 H3 素材清单对无档案参考图的
 * 识别共用这一份：两条路都在“看图写身份”，若各写一套，同一个角色有没有档案会得到
 * 两种详略完全不同的描述。改这里会同时改变两条提示词。
 */
export const CHARACTER_BODY_OBSERVATION_RULES = [
  '身体描述以可复现的可见形态为准：记录肩宽、躯干与四肢比例、胸腰臀对比、腰腹和臀腿轮廓；保留显著的大小、宽窄和胖瘦差异，不擅自瘦身、美化或夸大，也不把具体特征一律概括成“丰满”。',
  '成年人物的乳房形态在画面有依据时具体描述：相对胸廓与腰部的体积、向前突出程度、上部饱满度、下缘轮廓、可见的间距、下垂或不对称；这些是观察维度，不是必须凑齐的属性，看不清时不要补写。未成年或年龄无法确认的角色只描述一般体态与服装，不展开乳房细节。',
  '区分裸露皮肤、衣物覆盖下的外轮廓与透过衣料可见的细节。服装写清领口、松紧、覆盖或露出部位、镂空与可见透明度；不要把低领误写成透明，也不要回避确实可见的身体特征。',
  '衣物支撑、挤压、遮挡或透视会影响形态：只能描述画面中的轮廓，不能据此断言衣物下的自然形状；不估算罩杯、精确围度或不可见的解剖细节，不用“性感”“诱人”等主观评价代替形态。',
].join('\n');

/**
 * 用户手填的自定义描述：优先级高于看图检测出来的描述。
 * 两者重复时只保留自定义的说法，冲突时以自定义为准，自定义没提到的可见特征照常保留。
 */
export function characterCustomDescriptionRule(custom: string) {
  const value = custom.trim().slice(0, 2000);
  if (!value) return '';
  return [
    '用户另外给了自定义描述，它是最高优先级的事实来源：',
    `自定义描述：${value}`,
    '把自定义描述和你看图得到的描述合并成一段完整描述：同一个部位、服装或配饰两边都写了时，只保留自定义的说法；冲突时以自定义为准；自定义没提到的可见特征照常保留。不要输出两段并列的说法。',
  ].join('\n');
}

/**
 * 画面没拍到的部位要合理补全：只看到上半身时，下半身与鞋按同一套服装的风格、材质、颜色
 * 自然补出来（只看到胸罩就补同款内裤；裸腿、丝袜、吊带袜都可以），整体必须是一套衣服，
 * 不能留给生成模型随机发挥。补出来的部分在 notes 里注明是推断。
 */
export const CHARACTER_OUTFIT_COMPLETION_RULE = [
  '画面常常只拍到半身：只看到胸罩/背心、看不到下半身时，按同一套服装的材质与颜色补出合理的内裤或下装（裸腿、丝袜、吊带袜都可以，但要与上身风格统一）；只拍到膝上时补出小腿、脚与鞋。补全必须整体一致，不能混搭两套衣服。',
  'description 里要把补全后的整套穿着从头到脚写齐（内衣/上衣、下装、鞋袜、配饰），否则后续生图会因为没写而随机换装；补全出来的部位在 notes 里注明“下半身/鞋是推断”。',
].join('\n');

/**
 * 视频转人物原型的分析提示词。
 * 帧图像由调用方按时间顺序追加在文本之后，所以这里只描述任务与输出契约。
 * description 刻意不写版式、背景与布光：那些属于三视图模板和参考图纪律，
 * 写进人物描述会顶掉用户剧本里的场景、服装与动作。
 * 主体不限于人：动物、怪物、机器人同样可以做成原型，只是不套用族裔/母语/口音那套人物推断。
 */
export function characterVideoDraftPrompt(frameCount: number, _existingNames: string[] = [], customDescription = '') {
  const system = [
    `你是角色原型分析师。用户给你同一段视频里按时间顺序抽出的 ${frameCount} 张帧。`,
    '',
    '任务：认出画面里的主要角色（人物、动物或虚构角色都算），产出一份可以直接驱动生图的角色原型。',
    '',
    '规则：',
    '- 只写画面里真实看得见的特征。看不清的（眼睛颜色、纹身、饰品细节）写“看不清”，不要臆造；画面没拍到的部位属于下面的补全规则，不算臆造。',
    CHARACTER_NAME_RULE,
    '- 主体是人时，族裔、母语、口音属于合理推断：要给出结果，同时在 notes 里说明这是推断而非画面事实。',
    '- 主体不是人时（猫狗等动物、怪物、机器人、玩偶）：不写族裔、母语、口音与对白语言标记。',
    '- description 用第三人称中文。主体是人时按这个顺序组织：年龄段与性别、族裔、母语与口音、对白语言标记、外貌（肤色/发型/脸型/眉眼鼻唇）、身形比例、画面里的穿着；主体不是人时改按：物种或形态、头部与面部特征、毛色或材质、体型比例、画面里的穿着或装备。',
    CHARACTER_BODY_OBSERVATION_RULES,
    CHARACTER_OUTFIT_COMPLETION_RULE,
    ...(characterCustomDescriptionRule(customDescription) ? [characterCustomDescriptionRule(customDescription)] : []),
    '- 对白语言标记写成 `英文对白标为 [English]`、`中文对白标为 [Chinese]` 这样的形式；如果主体是人且大概率不说英语或中文，就只写它实际使用的语言。',
    '- description 里不要写参考图有几个视角、背景是否纯白、布光方式，也不要写动作、镜头与场景调度——那些由后续提示词决定。',
    `- keep 从 1 到 ${frameCount} 里挑最适合当参考图的帧号，最多 6 个，按时间顺序排列，优先全身、正面、清晰、少遮挡、少运动模糊的帧。`,
    '- crop 是参考图的取景框，格式 [x,y,w,h]，四个数都是相对整帧的比例（0–1）：把主体的头与肩（含头发；动物等取头部）框出来，只框头肩，绝不要包含胸部及以下。这只限制裁剪框，description 仍根据完整候选帧描述可见的身体与服装。',
    '- crop 不要框进背景里的其他角色或大面积环境。选中帧里主体位置差异大时，取一个能同时覆盖多数选中帧的框。',
    '- 如果画面里没有任何可辨认的主体（纯风景、空白、全模糊），或主体小到认不出特征，keep 返回空数组，crop 也留空，并在 notes 里说清楚。',
    '- 只输出一个 JSON 对象，前后不要任何解释文字。',
    '',
    'JSON 字段：',
    '{"language":"母语与口音，一句话；主体不是人时留空","description":"完整的角色描述","keep":[1,3,5],"crop":[0.28,0.06,0.5,0.34],"notes":"哪些是推断、哪些看不清"}',
  ].join('\n');
  return { system, user: `这是同一段视频的 ${frameCount} 张帧，按时间顺序给出。请按要求输出 JSON。` };
}

/**
 * 照片/插画建档的分析提示词。
 * 主体不限于人：动物、怪物、机器人、玩偶都允许，只有「画面里没有任何可辨认主体」才算失败。
 *
 * `imageCount > 1` 时用户一次选了同一角色的多张图片：模型必须把它们当成同一个角色，
 * 以第 1 张为主体基准，其余图片补充视角与服装细节；真的不是同一角色时按第 1 张建档并说明。
 */
export function characterImageDraftPrompt(_existingNames: string[] = [], imageCount = 1, customDescription = '') {
  const multiple = imageCount > 1;
  return {
    system: [
      multiple
        ? `你是角色原型分析师。用户一次上传了 ${imageCount} 张同一角色的参考图片（同一角色的不同角度、不同服装，或同一张设计表的分张截图都算）。`
        : '你是角色原型分析师。根据用户上传的一张图片，为画面里的主要角色建立可复用的原型。',
      '主体可以是人物，也可以是动物（猫、狗、鸟等）、怪物、机器人或玩偶；按物种或形态描述即可。',
      '只描述看得见的年龄段、面部或头部、发型或毛色、身形、服装或材质与固定特征，看不清的细节说明看不清；画面没拍到的部位按下面的补全规则合理补出整套穿着，不算臆造。',
      CHARACTER_BODY_OBSERVATION_RULES,
      CHARACTER_OUTFIT_COMPLETION_RULE,
      ...(characterCustomDescriptionRule(customDescription) ? [characterCustomDescriptionRule(customDescription)] : []),
      ...(multiple
        ? [
            '以第 1 张图片的主体为基准，其余图片只用来补充同一角色的面部、发型、体型与固定特征；如果几张图明显不是同一角色，按第 1 张建档，并在 notes 说明。',
            '服装、鞋、腰带与配饰只写第 1 张（主视角）那一套，按从外到内、从上到下描述；第 1 张看不到的部位按同一套服装自然补全，并注明是推断。其它图片换了衣服或配饰时只在 notes 里说明差异，不要写进 description，也不要写成“服装按图不同”的多套目录。',
          ]
        : [
            '照片、插画或截图均可；同一角色的多视角参考图仍视为同一个角色。存在多个主体时选择最主要的一个，并在 notes 说明选择。',
          ]),
      CHARACTER_NAME_RULE,
      '不要凭外貌推断族裔、国籍、母语、口音或音色。主体不是人时同样不要编造对白语言。',
      'description 用第三人称中文，最多 2000 字，不包含背景、参考图版式、光线、动作或镜头调度。',
      multiple
        ? '所有图片里都没有可辨认主体（纯风景、空白、全模糊）时 has_subject 返回 false，description 留空，notes 说明原因。'
        : '画面里没有任何可辨认主体（纯风景、空白、全模糊）时 has_subject 返回 false，description 留空，notes 说明原因。',
      '只输出 JSON：{"has_subject":true,"description":"角色外观描述（含补全后的整套穿着）","notes":"哪些是看不清、哪些是推断（例如下半身或鞋）"}。',
    ].join('\n'),
    user: multiple
      ? `这是同一角色的 ${imageCount} 张参考图片，按选择顺序给出。请按要求输出原型 JSON。`
      : '请分析这张图片里的主要角色，按要求输出原型 JSON。',
  };
}

export interface HeadShoulderCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 校验模型给出的头肩框；无效框返回 null，避免生成无法辨认的身份参考。 */
export function parseHeadShoulderCrop(value: unknown): HeadShoulderCrop | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  if (!value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null;
  const [rawX, rawY, rawW, rawH] = value as number[];
  if (rawX < -0.05 || rawY < -0.05 || rawX + rawW > 1.05 || rawY + rawH > 1.05) return null;
  if (rawW < 0.12 || rawW > 0.95 || rawH < 0.12 || rawH > 0.7) return null;
  return {
    x: Math.min(Math.max(rawX, 0), 1 - rawW),
    y: Math.min(Math.max(rawY, 0), 1 - rawH),
    w: rawW,
    h: rawH,
  };
}

/**
 * 人物原型三视图提示词。版式固定为「到肩大头照 + 正面/侧面/背面无头三视图，等距排列」，
 * 风格是 80 年代 found-footage 颗粒质感，纯白无缝背景。
 *
 * 用户给的这句版式原文尽量逐字保留：参考图对画面的约束力很强，风格与版式词写在最前
 * 面才压得住参考图自己的调性（实测把风格词放在后面会被参考图的高清数码感吃掉）。
 * 后面几行补的是实测里反复出问题的地方——无头视图必须写明「头部与颈部不入画」，
 * 否则上游会把头裁掉一半顶在画面上沿；再补等身高、到脚完整入画与裁切基线对齐。
 */
export function characterTurnaroundPrompt(description: string) {
  return [
    '图片1真人角色设计参考图，同一角色，从左到右，到肩大头照，然后正面、侧面、背面无头三视图，等距排列。',
    'Grainy 1980s found-footage aesthetic, low-quality cheap phone camera capture, 80年代真人照片色调和质量。',
    '干净纯白背景，角色设计参考图，比例一致，无文字，无水印。',
    '',
    `人物：${description.trim()}`,
    '',
    '参考图由多张照片拼成时，整套服装、鞋、腰带与配饰只采用第一张（左上角第一格，即主视角；参考图只有一张时就是整张图）里人物的穿着；其它格子只用于确认同一角色的面部、发型与体型，不得把其它格子的衬衫、外套、制服、鞋或配饰画进三视图，四个视图之间也不得换装、混搭或改色。第一格看不到下装或鞋时，按同一套上装的材质与颜色自然补全，不得改穿其它格子的下装。',
    '',
    '四个视图等身高、等比例、同一镜头焦段、同一服装与发型，等宽等距排列、裁切基线对齐。无头三视图的头部与颈部完全不入画（从肩线以下开始，画面顶端不出现头顶或头发），但身体完整入画到脚、不被裁切。',
    '',
    '不出现第二个人，无文字无标题无水印无边框。',
  ].join('\n');
}
