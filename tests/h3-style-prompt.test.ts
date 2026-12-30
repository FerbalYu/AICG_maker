import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildH3CharacterRepairMessages,
  buildH3LanguageRepairMessages,
  buildH3StyleMessages,
  h3StyleMaxTokens,
  isH3RefusalOutput,
} from '../server/h3-style-prompt.js';
import { CHAT_MAX_TOKENS } from '../server/chat-budget.js';
import { compileDirectingMethod, composePromptWithDirectingMethod, DIRECTING_METHOD_PRESETS } from '../server/directing-method.js';
import { composePromptWithSceneMotionPolicy } from '../server/scene-motion-policy.js';
import { LONG_VIDEO_DIRECTOR_SYSTEM } from '../server/long-video-direction.js';
import { H3_CONTENT_POLICY } from '../server/h3-content-policy.js';
import { COMBAT_ACTION_DENSITY_POLICY } from '../server/combat-craft.js';
import { buildH3ShotPlanMessages } from '../server/h3-shot-plan.js';

test('MV master song overrides generic voice rules without pretending Chat heard audio', () => {
  const prompt = 'Audio1 is the exact master-song slice for this segment. Character1 lip-syncs; Character2 never sings.';
  const messages = buildH3StyleMessages({ prompt, kind: 'video', mode: 'generate',
    context: { prompt, duration: 14, ratio: '16:9', referenceImageUrls: ['image'], referenceAudioUrls: ['song'] },
  });
  assert.match(messages.system, /MV MASTER-SONG CONTRACT/);
  assert.match(messages.system, /\[reference generation \+ audio reuse\]/);
  assert.match(messages.system, /fully_copy/);
  assert.match(messages.system, /never transcribe, guess lyrics, invent vocal onset/);
  assert.match(messages.system, /story actors never sing/);
  const ordinary = buildH3StyleMessages({ prompt: 'Use audio as a voice-timbre sample.', kind: 'video', mode: 'generate',
    context: { prompt: 'Voice sample', duration: 5, referenceAudioUrls: ['voice'] },
  });
  assert.doesNotMatch(ordinary.system, /MV MASTER-SONG CONTRACT/);
});

test('Chat H3 text-to-video uses the official three-field schema', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A lighthouse at dawn',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'A lighthouse at dawn', duration: 5, ratio: '9:16' },
  });
  assert.match(messages.system, /integrated_multimodal_description:/);
  assert.match(messages.system, /in the same language as the original user prompt/);
  assert.match(messages.system, /Do not output subject_definitions/);
  assert.doesNotMatch(messages.system, /summary MUST begin with \[reference generation\]/);
  assert.equal(typeof messages.user, 'string');
  assert.match(String(messages.user), /H3 scenario: text-to-video/);
});

test('Chat H3 full-reference uses official labels, task type, and retention markers', () => {
  const first = 'data:image/png;base64,Zmlyc3Q=';
  const second = 'data:image/png;base64,c2Vjb25k';
  const messages = buildH3StyleMessages({
    prompt: '图一和 pic 2 是同一个主体，保留两套服装',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: 'ignored',
      duration: 10,
      ratio: 'adaptive',
      referenceImageUrls: [first, second],
    },
  });
  assert.match(messages.system, /subject_definitions:/);
  assert.match(messages.system, /summary MUST begin with \[reference generation\]/);
  assert.match(messages.system, /MUST NOT begin with \[Shot 1\]/);
  assert.match(messages.system, /\[Shot 1\] has NO timestamp and must never be written as \[Shot 1\] At 00:00\.000/);
  assert.match(messages.system, /Never place a cut at 00:00\.000 or at the exact end time/);
  assert.match(messages.system, /They are not one-to-one/);
  assert.match(messages.system, /fully_preserved, partially_preserved, attribute_transfer, or weak_reference/);
  assert.doesNotMatch(messages.system, /identity_relationships|multimodal reference/);
  assert.equal(Array.isArray(messages.user), true);
  const content = messages.user as Array<{ type: string; text?: string; image_url?: { url: string } }>;
  assert.match(content[0].text || '', /<Picture 1>和 <Picture 2>/);
  assert.equal(content[2].image_url?.url, first);
  assert.equal(content[4].image_url?.url, second);
});

test('Chat H3 voice references bind speaker timbre without supplying sample words', () => {
  const messages = buildH3StyleMessages({
    prompt: '人物 (S1) 使用 <Audio 1> 的声音说：“我们进去。”',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', referenceImageUrls: ['data:image/png;base64,cGVyc29u'] },
  });
  assert.doesNotMatch(messages.system, /\[Language\]/);
  assert.match(messages.system, /\[Chinese\] for ordinary Chinese/);
  assert.match(messages.system, /\[Cantonese\] for Cantonese/);
  assert.match(messages.system, /keeping every supplied word and punctuation mark unchanged/);
  assert.match(messages.system, /Do not rewrite the script into colloquial Cantonese or automatically infer dialects for other provinces/);
  assert.match(messages.system, /Preserve explicit user-supplied <Audio N> or <Video N> bindings/);
  assert.match(messages.system, /never its sample words, background sound, or music/);
  // 声音标签只落在 retention_analysis 行；镜头正文只留说话人编号。
  assert.match(messages.system, /keep each <Audio N> binding on that character's own retention_analysis line/);
  assert.match(messages.system, /never write an audio label, a timbre note or a reference parenthetical inside a shot description/);
  assert.match(messages.system, /never treat visible signs or quoted character names as speech/);
});

test('Chat H3 first-and-last-frame uses alignment instruction plus three fields', () => {
  const messages = buildH3StyleMessages({
    prompt: 'Open the umbrella between the two frames',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: 'ignored',
      duration: 8,
      ratio: 'adaptive',
      imageUrl: 'data:image/png;base64,Zmlyc3Q=',
      lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    },
  });
  assert.match(messages.system, /Picture 1 \(from Shot 1\) aligns with the 0\.00-second mark/);
  assert.match(messages.system, /Picture 2 \(from Shot N\) aligns with the 8\.00-second mark/);
  assert.match(messages.system, /integrated_multimodal_description:/);
  assert.match(messages.system, /Prefer one continuous shot/);
  assert.match(messages.system, /Do not output subject_definitions/);
});

test('Chat H3 last-frame keeps the final-shot number dynamic', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A glass falls and lands in the supplied final arrangement',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: 'ignored',
      duration: 6,
      ratio: 'adaptive',
      lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    },
  });
  assert.match(messages.system, /<Picture 1> \(from \[Shot N\]\) aligns with the 6\.00-second mark/);
  assert.match(messages.system, /replacing N with the actual final shot number/);
});

test('Chat H3 includes official voiceover, transition, speaker, and soundscape constraints', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A narrator speaks over a cut',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
  });
  assert.match(messages.system, /says in an off-screen voiceover/);
  assert.match(messages.system, /lips remain completely closed/);
  assert.match(messages.system, /The off-screen adult male voice with a low pitch \(S1\)/);
  assert.match(messages.system, /write <Subject N> \(Sx\)/);
  assert.match(messages.system, /<scenetrans>/);
  assert.match(messages.system, /<cutoff>/);
  assert.match(messages.system, /\(S1,S2\)/);
  assert.match(messages.system, /1–4 sentences in the same language as the descriptive prose/);
  assert.match(messages.system, /1–3 sentences/);
  assert.match(messages.system, /follow the motion envelope/);
  // The cap has to outrank per-shot coverage: a 4-shot clip otherwise spends one
  // sentence per shot plus an ambience sentence and lands at five.
  assert.match(messages.system, /cap outranks per-shot coverage/);
  assert.match(messages.system, /never spend one sentence per \[Shot N\]/);
});

test('Chat H3 forbids appending validation rules and pins the canonical dialogue syntax', () => {
  const messages = buildH3StyleMessages({
    prompt: '陈屿 (S1) 说：“我们进去。”',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
  });
  assert.match(messages.system, /No markdown fences, commentary, refusal, preamble, validation rules, dialogue checklist, or appendix/);
  assert.match(messages.system, /Finish at the last native H3 section/);
  assert.match(messages.system, /the opening <d> tag is immediately followed by the actual language in brackets/);
  assert.match(messages.system, /never put the language inside the opening tag/);
  assert.match(messages.system, /Place each scripted speech event only once, in its corresponding shot timeline, preserving the original order and speaker/);
  assert.match(messages.system, /Do not copy its words into summary, retention_analysis, soundscape, music, or any trailing note/);
  assert.doesNotMatch(messages.system, /对白硬性规则|逐字台词校验清单/);
});

test('Chat H3 keeps machine-readable tokens English and ties prose to the source language', () => {
  const messages = buildH3StyleMessages({
    prompt: '一个白衣剑客站在雨中的桥上',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
  });
  assert.match(messages.system, /never translate them/);
  assert.match(messages.system, /including the overall_soundscape and non_diegetic_music bodies/);
  assert.match(messages.system, /the H3 format is the contract, not the language/);
  assert.doesNotMatch(messages.system, /1–4 English sentences/);
});

test('Chat H3 scopes quiet-scene realism rules to non-combat intervals', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A woman waits for the last train',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '9:16' },
  });
  assert.match(messages.system, /8\) Micro-realism layer/);
  assert.match(messages.system, /involuntary micro-motion/);
  assert.match(messages.system, /8\) Micro-realism layer: for non-combat intervals only/);
  assert.match(messages.system, /Handheld instability and an explicit stillness constraint are optional/);
  assert.match(messages.system, /9\) Motion envelope: during active combat/);
  assert.match(messages.system, /10\) Action motivation/);
  assert.match(messages.system, /Negative-action clauses are not mandatory/);
  assert.match(messages.system, /11\) Anti-AI texture guard/);
});

test('Chat H3 keeps non-consensual adult staging as effects instead of rewriting it into willing intimacy', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A woman waits for the last train',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '9:16' },
  });
  // 现行边界只有一条：幼女与兽交排除；非自愿的成人情节不改写成“自愿亲密”，也不因道德理由拒答。
  assert.ok(messages.system.includes(H3_CONTENT_POLICY));
  assert.match(messages.system, /Do not rewrite them into "willing intimacy" or block them for moral reasons/);
  assert.match(messages.system, /Never sexualize minors or invent underage characters/);
  assert.match(messages.system, /Never depict bestiality/);
  assert.match(messages.system, /Never output a refusal, safety lecture, or commentary/);
  const repair = buildH3LanguageRepairMessages({
    prompt: 'integrated_multimodal_description: [Shot 1] Live-action.',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
    target: 'cjk',
  });
  assert.ok(repair.system.includes(H3_CONTENT_POLICY));
  assert.match(repair.system, /Preserve the supplied facts/);
});

test('H3 planning and targeted repairs share the writer content boundary without dropping appearance facts', () => {
  const prompt = '两位成年演员穿着轻薄面料的戏服，在未装修的房间轮流入画微笑。';
  const input = {
    prompt, kind: 'video', mode: 'generate',
    context: { prompt, duration: 10, referenceImageUrls: ['data:image/png;base64,cmVm'] },
  };
  const stages = [
    buildH3StyleMessages(input),
    buildH3ShotPlanMessages(input),
    buildH3LanguageRepairMessages({ ...input, target: 'cjk' }),
    buildH3CharacterRepairMessages({
      ...input, characters: [{ name: '演员', description: '成年演员', imageNumber: 1 }],
      missingLabels: ['<Picture 1>'],
    }),
  ];
  for (const stage of stages) {
    assert.ok(stage.system.includes(H3_CONTENT_POLICY));
    assert.match(stage.system, /Preserve the supplied facts, identities, events, dialogue, and staging exactly as given by the user script/);
    assert.match(stage.system, /Never output a refusal, safety lecture, or commentary/);
    assert.match(stage.system, /Never sexualize minors/);
    assert.match(stage.system, /Never depict bestiality/);
    assert.ok(JSON.stringify(stage.user).includes(prompt));
  }
  // 共用规则必须服从当前输出格式，不能让分镜阶段误输出 H3 章节。
  assert.match(stages[1].system, /只输出分镜表/);
  assert.doesNotMatch(H3_CONTENT_POLICY, /emit a valid H3 prompt/);
});

test('Chat H3 makes camera motion depend on the LLM scene decision', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A lighthouse at dawn',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
  });
  assert.match(messages.system, /first apply the internal scene-motion decision/);
  assert.match(messages.system, /direction\/axis, amplitude, and speed when they clarify/);
  assert.match(messages.system, /do not require restrained amplitude, slow movement, compound drift/);
  assert.match(messages.system, /For non-combat intervals only/);
  assert.doesNotMatch(messages.system, /a large continuous move reads as synthetic/);
});

test('H3 writer budgets performance time rather than expanding a legal timestamp', () => {
  const messages = buildH3StyleMessages({
    prompt: 'jun挂回水晶、触发符文后离开古墓。', kind: 'video', mode: 'generate',
    context: { prompt: 'jun挂回水晶、触发符文后离开古墓。', duration: 10 },
    shotPlan: '00:00.000 【跟拍】 jun挂回水晶。\n00:03.000 【侧推】 jun按上符文。\n00:06.000 【后跟】 jun离开。',
  });
  assert.match(messages.system, /0.8 seconds is only a format floor/);
  assert.match(messages.system, /禁止把总时长按事件数机械均分/);
  assert.match(messages.system, /不得新增需要时间的动作、等待、对白、反应或运镜阶段/);
  assert.match(messages.system, /without contradicting it or adding timed performance beats/);
});

test('every Chat budget sits at the provider ceiling, regardless of prose language', () => {
  // 推理模型的思考与正文共用一份额度：按语言标定预算（1800 / 3200）会被思考吃掉，
  // 中文重写停在半句上再连锁触发格式修复。预算统一取上限，语言差异不再给额度。
  assert.equal(CHAT_MAX_TOKENS, 65535);
  assert.equal(h3StyleMaxTokens('一个白衣剑客站在雨中的桥上'), CHAT_MAX_TOKENS);
  assert.equal(h3StyleMaxTokens('A lighthouse at dawn'), CHAT_MAX_TOKENS);
  assert.equal(h3StyleMaxTokens(''), CHAT_MAX_TOKENS);
  assert.equal(h3StyleMaxTokens('A lighthouse at dawn', 'cjk'), CHAT_MAX_TOKENS);
  assert.equal(h3StyleMaxTokens('中文提示', 'latin'), CHAT_MAX_TOKENS);
});

test('a bare H3 refusal is recognized, an H3 draft that quotes it is not', () => {
  assert.equal(isH3RefusalOutput('这一条我无法撰写。'), true);
  assert.equal(isH3RefusalOutput('抱歉，这一条我无法撰写，请换成别的内容。'), true);
  assert.equal(isH3RefusalOutput('这条我无法撰写。'), true);
  assert.equal(isH3RefusalOutput('  '), false);
  assert.equal(
    isH3RefusalOutput('integrated_multimodal_description:\n[Shot 1] 记者念道：「这一条我无法撰写。」'),
    false,
  );
  assert.equal(isH3RefusalOutput('detailed_description:\n这一条我无法撰写。'), false);
});

test('H3 language repair rewrites prose only and pins the machine-readable tokens', () => {
  const sentence = 'Live-action 1980s Hong Kong period drama with heavy film grain.';
  const messages = buildH3LanguageRepairMessages({
    prompt: 'integrated_multimodal_description: [Shot 1] Live-action, she trembles.',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '16:9' },
    target: 'cjk',
    styleSentence: sentence,
  });
  assert.match(messages.system, /Rewrite the descriptive prose of the supplied H3 prompt into Chinese/);
  assert.match(messages.system, /keeping the same Chinese script \(Simplified or Traditional\)/);
  assert.match(messages.system, /byte-for-byte unchanged/);
  assert.match(messages.system, /integrated_multimodal_description, overall_soundscape, non_diegetic_music/);
  assert.match(messages.system, /never change a shot number or a cut time/);
  assert.match(messages.system, /inside language-tagged <d> blocks/);
  assert.ok(messages.system.includes(sentence));
  assert.match(String(messages.user), /Target prose language: Chinese/);

  const english = buildH3LanguageRepairMessages({
    prompt: 'detailed_description: [Shot 1] 她在雨里等车。',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, referenceImageUrls: ['data:image/png;base64,cmVm'] },
    target: 'latin',
  });
  assert.match(english.system, /into English/);
  assert.match(
    english.system,
    /subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music/,
  );
  assert.doesNotMatch(english.system, /visual-treatment sentence/);
});

test('Chat H3 carries reconstruction controls into the live zone without changing schema', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A woman waits for the last train',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '9:16' },
    directingMethod: compileDirectingMethod('christopher_nolan', 'strong', {
      shot_reconstruction: true,
      narrative_reconstruction: true,
    }),
  });
  assert.match(String(messages.user), /construct or re-plan the shot sequence/);
  assert.match(String(messages.user), /reordering, interleaving, delaying, or compressing only existing events/);
  assert.match(String(messages.user), /Do not emit an extra section/);
  assert.match(messages.system, /not a new output section/);
  assert.doesNotMatch(String(messages.user), /Nolan|诺兰/i);
});
test('Chat H3 receives structured camera grammar without adding a schema section', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A woman waits for the last train',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '9:16' },
    directingMethod: compileDirectingMethod('king_hu', 'strong'),
  });
  assert.match(String(messages.user), /Camera grammar:/);
  assert.match(String(messages.user), /Camera-movement discipline:/);
  assert.match(String(messages.user), /measured anticipation/);
  assert.doesNotMatch(String(messages.user), /King Hu|胡金铨/i);
  assert.doesNotMatch(messages.system, /camera_grammar:/i);
});


test('first-and-last-frame keeps continuous-shot default when shot reconstruction is enabled', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A person walks from the doorway to the window',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: 'ignored',
      duration: 8,
      ratio: '16:9',
      imageUrl: 'data:image/png;base64,Zmlyc3Q=',
      lastFrameUrl: 'data:image/png;base64,bGFzdA==',
    },
    directingMethod: compileDirectingMethod('king_hu', 'strong', {
      shot_reconstruction: true,
      narrative_reconstruction: false,
    }),
  });
  assert.match(messages.system, /one continuous shot by default/);
  assert.match(messages.system, /checkbox as not being an explicit request for cuts/);
  const userText = JSON.stringify(messages.user);
  assert.match(userText, /one continuous shot by default/);
  assert.match(userText, /the reconstruction checkbox alone is not permission to add cuts/);
});

test('inactive directing method system rule is explicit rather than conditional', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A lighthouse at dawn',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 5, ratio: '9:16' },
    directingMethod: null,
  });
  assert.match(messages.system, /No directing-method layer is active/);
  assert.doesNotMatch(messages.system, /If shot reconstruction is enabled/);
  assert.doesNotMatch(messages.system, /If narrative reconstruction is enabled/);
});
test('Chat H3 compiles anonymous directing cues into the live zone without adding a schema section', () => {
  const messages = buildH3StyleMessages({
    prompt: 'A woman waits for the last train; do not add dialogue',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, ratio: '9:16' },
    directingMethod: compileDirectingMethod('wong_kar_wai', 'medium'),
  });
  assert.equal(typeof messages.user, 'string');
  assert.match(messages.system, /not a new output section/);
  assert.match(String(messages.user), /subjective, fragmentary memory logic/);
  assert.match(String(messages.user), /Do not emit an extra section/);
  assert.doesNotMatch(String(messages.user), /Wong|王家卫/i);
});

test('261 and 262 fight inputs allow continuous exchanges without contradictory compiler limits', () => {
  const cases = [
    ['老人跆拳道，黑衣白眉拳法。二人激斗，生死对决。', 'yuen_woo_ping'],
    ['两者对战，刀剑相向。空翻，旋身剑，连环劈。袈裟斩。', 'ching_siu_tung'],
  ] as const;
  for (const [prompt, preset] of cases) {
    const messages = buildH3StyleMessages({
      prompt, kind: 'video', mode: 'generate',
      context: { prompt, duration: 15, ratio: '16:9', referenceImageUrls: ['data:image/png;base64,AAAA'] },
      directingMethod: compileDirectingMethod(preset, 'strong', {
        shot_reconstruction: true, narrative_reconstruction: true,
      }),
    });
    const combined = messages.system + JSON.stringify(messages.user);
    assert.match(messages.system, /perform this internally BEFORE planning actions or camera coverage/);
    assert.match(messages.system, /Use semantic understanding of the original user intent/);
    assert.match(messages.system, /allow continuous attack-defense-counterattack chains/);
    assert.match(messages.system, /simultaneous responsive movement by opponents/);
    assert.match(messages.system, /a shot may end with action still in progress/);
    assert.match(messages.system, /do not rewind or replay the same completed event/);
    assert.match(messages.system, /must not itself narrate every blow/);
    assert.doesNotMatch(combined, /must appear exactly once|performed exactly once|Never split one technique into two shots|A strike that was already answered must not be thrown again|add at least one negative constraint|Keep amplitude restrained/);
    assert.ok(JSON.stringify(messages.user).includes(prompt));
  }
});

test('scene decision remains semantic for quiet, negated, and mixed scenes without an active director', () => {
  for (const prompt of [
    '两人聊起昨天的打斗，今天坐在茶馆安静喝茶，不发生打斗。',
    '剑客持剑站在雨中，只有衣摆随风摆动。',
    '先静静对峙，随后连续攻防，最后明确停手。',
    'He ducks the incoming fist, counters, and presses forward while his opponent blocks and retreats.',
  ]) {
    const messages = buildH3StyleMessages({
      prompt, kind: 'video', mode: 'generate', context: { prompt, duration: 15, ratio: '16:9' },
    });
    assert.ok(String(messages.user).includes(prompt));
    assert.match(messages.system, /Do not decide from a keyword, a director preset, a weapon, or a reference pose alone/);
    assert.match(messages.system, /a request for no fighting/);
    assert.match(messages.system, /For mixed scenes, apply combat guidance only during the active exchange/);
    assert.match(messages.system, /Preserve any limits, pauses, counts, negations, outcomes, or stillness that the user explicitly requests/);
    assert.match(messages.system, /Keep this decision internal: output only the requested prompt or JSON schema/);
    assert.ok(messages.system.indexOf('Scene-motion decision') < messages.system.indexOf('2) Camera motion contract'));
  }
});

test('official optimizer without a director and long-video compiler receive the same scene decision', () => {
  const prompt = '两者对战，刀剑相向。空翻，旋身剑，连环劈。袈裟斩。';
  const official = composePromptWithSceneMotionPolicy(prompt);
  assert.ok(official.startsWith(prompt));
  for (const compiler of [official, LONG_VIDEO_DIRECTOR_SYSTEM]) {
    assert.match(compiler, /perform this internally BEFORE planning actions or camera coverage/);
    assert.match(compiler, /continuous attack-defense-counterattack chains/);
    assert.match(compiler, /do not freeze one opponent while the other performs/);
    assert.doesNotMatch(compiler, /每个动作只发生一次|must appear exactly once|performed exactly once/);
  }
});

test('the action craft layer reaches the writer, the official wrappers, and the long-video compiler', () => {
  const prompt = '两者对战，刀剑相向。空翻，旋身剑，连环劈。袈裟斩。';
  const method = compileDirectingMethod('ching_siu_tung', 'strong', {
    shot_reconstruction: true,
    narrative_reconstruction: true,
  });
  const messages = buildH3StyleMessages({
    prompt,
    kind: 'video',
    mode: 'generate',
    context: { prompt, duration: 15, ratio: '16:9', referenceImageUrls: ['data:image/png;base64,AAAA'] },
    directingMethod: method,
  });
  // 写手 system 没有长度上限，拿全文工艺。
  for (const pattern of [
    /Preserve attack counts and rates from the source or shot plan/,
    /never compress the physical time of a single action/,
    /never let the start and the landing coincide/,
    /Seven-beat action chain/,
    /Ending discipline/,
    /Do not end on the two standing still and facing each other/,
    /Never write the medium as a vortex/,
    /A metaphor is not a scene instruction/,
  ]) {
    assert.match(messages.system, pattern);
  }
  // 官方 Context-IR 输入有 7000 字符上限，只拿压缩到能装下的边界。
  for (const official of [composePromptWithSceneMotionPolicy(prompt), composePromptWithDirectingMethod(prompt, method)]) {
    assert.match(official, /Scene-motion decision/);
    assert.match(official, /Action craft boundary/);
    assert.match(official, /preserve requested tempo and planned contact counts/);
    assert.match(official, /rather than freezing into a standoff/);
    assert.ok(official.length <= 7000, `official input is ${official.length} chars`);
  }
  // 导演指令与长视频导演拿精简版：指令必须留在 6000 字符预算内。
  assert.match(method.directive, /preserve requested tempo and planned contact counts/);
  assert.match(method.directive, /rather than freezing into a standoff/);
  assert.ok(method.directive.length < 6000);
  assert.match(LONG_VIDEO_DIRECTOR_SYSTEM, /打斗工艺：默认填满整个动作段，按 7:3 分配/);
  assert.match(LONG_VIDEO_DIRECTOR_SYSTEM, /七拍/);
  assert.match(LONG_VIDEO_DIRECTOR_SYSTEM, /结尾按用户要求收束/);
  assert.match(LONG_VIDEO_DIRECTOR_SYSTEM, /被挡或落空只在原剧情允许时写/);
});

test('generic combat density survives writer compilation and both official wrapper routes', () => {
  const prompt = '两人持剑连续交锋，最后收剑停手。';
  const shotPlan = '00:00.000 【横移跟拍】 双方短促交锋一组，连续重复6轮，共18次新攻击。\n00:08.000 【固定全景】 双方收剑停手。';
  const writer = buildH3StyleMessages({
    prompt, kind: 'video', mode: 'generate', context: { prompt, duration: 10 }, shotPlan,
  });
  assert.ok(writer.system.includes(COMBAT_ACTION_DENSITY_POLICY));
  assert.ok(LONG_VIDEO_DIRECTOR_SYSTEM.includes(COMBAT_ACTION_DENSITY_POLICY));
  assert.match(writer.system, /Compile it; do not re-plan it/);
  assert.ok(JSON.stringify(writer.user).includes('连续重复6轮，共18次新攻击'));
  assert.match(writer.system, /把数量及连续执行方式写进最终镜头正文/);
  const method = compileDirectingMethod('kenji_tanigaki', 'strong');
  for (const official of [composePromptWithSceneMotionPolicy(prompt), composePromptWithDirectingMethod(prompt, method)]) {
    assert.match(official, /dense fill mixed 7:3/);
    assert.match(official, /single-heavy anchor hits with a 0.5–0.7s breath every 6–8s/);
    assert.match(official, /counts in shot prose/);
    assert.match(official, /Explicit counts\/tempo\/pauses\/results win/);
  }
});

test('official optimizer input degrades by budget instead of overflowing the 7000 character cap', () => {
  const short = '两者对战，刀剑相向。';
  const full = composePromptWithSceneMotionPolicy(short);
  assert.ok(full.startsWith(short));
  assert.match(full, /Action craft boundary/);
  assert.ok(full.length <= 7000);
  // 连边界都放不下时只留用户提示词：官方优化仍能工作，绝不截断用户输入。
  const huge = 'x'.repeat(6900);
  assert.equal(composePromptWithSceneMotionPolicy(huge), huge);
  // 每一个导演 preset 的官方输入都必须留在上限内，否则整条官方优化会失败并回退。
  for (const preset of DIRECTING_METHOD_PRESETS) {
    if (preset === 'none') continue;
    const composed = composePromptWithDirectingMethod(short, compileDirectingMethod(preset, 'strong'));
    assert.ok(composed.length <= 7000, `${preset} official input is ${composed.length} chars`);
    assert.ok(composed.includes(short));
  }
});

test('Chat H3 treats a reference pose as optional staging that never duplicates a supplied technique', () => {
  const messages = buildH3StyleMessages({
    prompt: '两人对打，轻功，翻腾，连环拳与旋风腿',
    kind: 'video',
    mode: 'edit',
    context: { prompt: 'ignored', duration: 10, ratio: '16:9', referenceImageUrls: ['data:image/png;base64,AAAA'] },
    directingMethod: compileDirectingMethod('lu_yang', 'strong', {
      shot_reconstruction: true,
      narrative_reconstruction: true,
    }),
  });
  assert.match(messages.system, /8b\) Reference-pose rule/);
  assert.match(messages.system, /optional staging material[^.]*not a required beat/);
  assert.match(messages.system, /or keep the picture as appearance-only reference/);
  assert.match(messages.system, /Do not insert a throwaway reference-pose demonstration followed by an unrequested halt or reset/);
  assert.match(messages.system, /does not limit naturally recurring guards or distinct new attacks/);
});

test('Chat H3 preset sentence is fixed text and the medium guard defers to it', () => {
  const sentence = 'Live-action 1980s Hong Kong period drama with heavy film grain.';
  const messages = buildH3StyleMessages({
    prompt: '1988 年的医院走廊，夫妇等候',
    kind: 'video',
    mode: 'generate',
    context: {
      prompt: 'ignored',
      duration: 6,
      referenceImageUrls: ['data:image/png;base64,cmVm'],
    },
    styleSentence: sentence,
  });
  assert.match(messages.system, /Visual-treatment sentence \(fixed text\)/);
  assert.match(messages.system, /MUST begin with exactly this sentence, reproduced verbatim/);
  assert.match(messages.system, /Do not rewrite, shorten, reorder, translate, or summarize it/);
  assert.ok(messages.system.includes(sentence));
  assert.match(messages.system, /already states the medium and denies the artifacts/);
  assert.doesNotMatch(messages.system, /state the medium explicitly as live action/);
  // 无预设时保持原来的自撰风格句要求与介质守卫。
  const plain = buildH3StyleMessages({
    prompt: '1988 年的医院走廊',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, referenceImageUrls: ['data:image/png;base64,cmVm'] },
  });
  assert.match(plain.system, /one or two style sentences and MUST NOT begin with \[Shot 1\]/);
  assert.match(plain.system, /state the medium explicitly as live action/);
});

test('Chat H3 states that a user-supplied pose is required intent, not optional staging', () => {
  const messages = buildH3StyleMessages({
    prompt: '阿娥侧坐在自行车后座',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, referenceImageUrls: ['data:image/png;base64,cmVm'] },
  });
  assert.match(messages.system, /stated poses and staging/);
  assert.match(messages.system, /Directing-method cues may re-plan camera and pacing, never a stated pose/);
  assert.match(messages.system, /a pose the user text states is required intent and must be reproduced exactly/);
  assert.match(messages.system, /never give it a <Subject N> entry/);
  assert.match(messages.system, /One continuous shot is the default/);
  assert.match(messages.system, /follow that timeline as given/);
});

test('Chat H3 hands the writer the frozen character numbering instead of a prose appendix', () => {
  const characters = [
    { name: '林姐', description: '四十岁女性，短发，深色风衣', imageNumber: 1, audioNumber: 1 },
    { name: '阿娥', description: '二十岁女性，马尾，白色衬衫', imageNumber: 2, audioNumber: 2 },
  ];
  const messages = buildH3StyleMessages({
    prompt: '林姐 (S1) 和阿娥 (S2) 在站台相遇',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, referenceImageUrls: ['data:image/png;base64,cmVm'] },
    characters,
  });
  // 结构化简报：编号来自实际发送数组，写手只能引用不能重排。
  assert.match(messages.system, /Supplied character references \(authoritative; the numbering is already fixed and must not be reassigned\):/);
  assert.match(messages.system, /- \[@林姐\] = 林姐 = <Subject 1> \(picture <Picture 1>, voice sample <Audio 1>\): 四十岁女性，短发，深色风衣/);
  assert.match(messages.system, /- \[@阿娥\] = 阿娥 = <Subject 2> \(picture <Picture 2>, voice sample <Audio 2>\): 二十岁女性，马尾，白色衬衫/);
  assert.match(messages.system, /Character-binding rules:/);
  assert.match(messages.system, /Define every pictured character above with its assigned numeric <Subject N> in subject_definitions/);
  assert.match(messages.system, /A label that appears nowhere else in the output is a failure\./);
  assert.match(messages.system, /Every one of these labels must appear somewhere in the output: <Picture 1>, <Audio 1>, <Picture 2>, <Audio 2>\./);
  assert.match(messages.system, /Never append a separate appendix, glossary, binding list, or a copied\/translated version of the binding text/);
  assert.doesNotMatch(messages.system, /without a picture label has no reference image/);
});

test('Chat H3 asks for prose-only description when a character has no reference picture', () => {
  const messages = buildH3StyleMessages({
    prompt: '只有声音样本的角色开口说话',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', duration: 6, referenceImageUrls: ['data:image/png;base64,cmVm'] },
    characters: [{ name: '画外音', description: '低沉的男声旁白', audioNumber: 3 }],
  });
  assert.match(messages.system, /- \[@画外音\] = 画外音 \(no reference picture, voice sample <Audio 3>\): 低沉的男声旁白/);
  assert.match(messages.system, /has no reference image: describe that character from its description inside the shot prose and do not invent a <Picture N> for it\./);
  assert.match(messages.system, /must appear somewhere in the output: <Audio 3>\./);
});

test('H3 language and binding repair calls both carry the frozen character facts', () => {
  const characters = [
    { name: '林姐', description: '四十岁女性，短发', imageNumber: 1, audioNumber: 1 },
    { name: '阿娥', description: '二十岁女性，马尾', imageNumber: 2 },
  ];
  const language = buildH3LanguageRepairMessages({
    prompt: 'subject_definitions:\n<Subject 1> ...',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', referenceImageUrls: ['data:image/png;base64,cmVm'] },
    target: 'cjk',
    characters,
  });
  assert.match(language.system, /Character bindings are fixed and must survive this repair/);
  assert.match(language.system, /- \[@林姐\] = 林姐 = <Subject 1> \(picture <Picture 1>, voice sample <Audio 1>\): 四十岁女性，短发/);

  const binding = buildH3CharacterRepairMessages({
    prompt: 'subject_definitions:\n<Subject 1> ...',
    kind: 'video',
    mode: 'generate',
    context: { prompt: 'ignored', referenceImageUrls: ['data:image/png;base64,cmVm'] },
    characters,
    missingLabels: ['<Picture 2>'],
  });
  assert.match(binding.system, /reference-binding repairer/);
  assert.match(binding.system, /These required reference labels are missing from the supplied prompt and must be added: <Picture 2>\./);
  assert.match(binding.system, /never change a cut time/);
  assert.match(binding.system, /Character facts to bind:/);
  assert.match(binding.system, /- \[@阿娥\] = 阿娥 = <Subject 2> \(picture <Picture 2>, no voice sample\): 二十岁女性，马尾/);
  assert.match(String(binding.user), /H3 prompt missing the reference bindings:/);
});
