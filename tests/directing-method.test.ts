import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIRECTING_METHOD_PRESETS,
  MARTIAL_ACTION_DYNAMICS,
  compileDirectingMethod,
  composePromptWithDirectingMethod,
  isDirectingMethodPreset,
  isDirectingMethodStrength,
} from '../server/directing-method.js';
import {
  DIRECTING_METHOD_CATALOG,
  DIRECTING_METHOD_LABELS,
} from '../shared/directing-method-catalog.js';

test('catalog stays method-grouped and exposes a broad preset library', () => {
  assert.equal(DIRECTING_METHOD_PRESETS.length, 52);
  assert.equal(isDirectingMethodPreset('xu_haofeng'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(DIRECTING_METHOD_LABELS, 'xu_haofeng'), false);
  assert.equal(DIRECTING_METHOD_CATALOG.some((group) => /华语|国产/.test(group.label)), false);
  assert.deepEqual(
    DIRECTING_METHOD_CATALOG.map((group) => group.label),
    [
      '武侠 / 功夫',
      '东方史诗 / 战争',
      '科幻 / 奇观',
      '奇幻 / 冒险',
      '悬疑 / 心理',
      '恐怖 / 灵异',
      '都市 / 情绪 / 犯罪',
    ],
  );
  assert.equal(DIRECTING_METHOD_LABELS.james_cameron, '詹姆斯·卡梅隆');
  assert.equal(DIRECTING_METHOD_LABELS.paul_verhoeven, '保罗·范霍文');
  assert.equal(DIRECTING_METHOD_LABELS.steven_spielberg, '史蒂文·斯皮尔伯格');
  assert.equal(DIRECTING_METHOD_LABELS.akira_kurosawa, '黑泽明');
  assert.equal(DIRECTING_METHOD_LABELS.alfred_hitchcock, '阿尔弗雷德·希区柯克');
  assert.equal(DIRECTING_METHOD_LABELS.pang_brothers, '彭氏兄弟（彭顺、彭发）');
  assert.equal(DIRECTING_METHOD_LABELS.christopher_nolan, '克里斯托弗·诺兰');
  assert.equal(DIRECTING_METHOD_LABELS.stanley_kubrick, '斯坦利·库布里克');
  assert.equal(DIRECTING_METHOD_LABELS.jiang_wen, '姜文');
  assert.equal(DIRECTING_METHOD_LABELS.quentin_tarantino, '昆汀·塔伦蒂诺');
  assert.equal(DIRECTING_METHOD_LABELS.kitano, '北野武');
  assert.equal(DIRECTING_METHOD_LABELS.koreeda, '是枝裕和');
  assert.equal(DIRECTING_METHOD_LABELS.mizoguchi, '沟口健二');
  assert.equal(DIRECTING_METHOD_LABELS.ozu, '小津安二郎');
  assert.equal(DIRECTING_METHOD_LABELS.wes_anderson, '韦斯·安德森');
  assert.equal(DIRECTING_METHOD_LABELS.leone, '莱昂内');
  assert.equal(DIRECTING_METHOD_LABELS.tarkovsky, '塔可夫斯基');
  assert.equal(DIRECTING_METHOD_LABELS.kenji_tanigaki, '谷垣健治');
  assert.equal(DIRECTING_METHOD_LABELS.ning_hao, '宁浩');
  assert.equal(DIRECTING_METHOD_LABELS.wuershan, '乌尔善');
});

test('every active catalog preset compiles a complete auditable IR', () => {
  const summaries = new Set<string>();
  const directives = new Set<string>();
  for (const preset of DIRECTING_METHOD_PRESETS) {
    if (preset === 'none') continue;
    const method = compileDirectingMethod(preset, 'strong');
    assert.ok(method, `${preset} should compile`);
    assert.equal(
      Object.keys(method.ir).length,
      6 + (preset in MARTIAL_ACTION_DYNAMICS ? 1 : 0) + (method.ir.camera_grammar ? 1 : 0),
    );
    for (const [field, value] of Object.entries(method.ir)) {
      if (field === 'action_dynamics') {
        assert.equal(Object.values(value).every((item) => String(item).trim().length > 0), true);
      } else if (field === 'camera_grammar') {
        assert.equal(Object.values(value).every((items) => Array.isArray(items) && items.length > 0 && items.every((item) => typeof item === 'string' && item.trim().length > 0)), true);
      } else {
        assert.equal(Array.isArray(value), true, `${preset}.${field} should be an array`);
        assert.equal(value.every((item) => typeof item === 'string' && item.trim().length > 0), true);
      }
    }
    assert.match(method.directive, /Narrative structure:/);
    assert.match(method.directive, /Sound strategy:/);
    assert.equal(method.directive.includes(preset), false);
    assert.equal(method.directive.length < 6000, true, `${preset} directive should remain compact`);
    directives.add(method.directive);

    const summary = DIRECTING_METHOD_CATALOG.flatMap((group) => group.options)
      .find((option) => option.preset === preset)?.summary;
    assert.ok(summary?.trim(), `${preset} should expose a summary`);
    summaries.add(summary);
  }
  assert.equal(summaries.size, DIRECTING_METHOD_PRESETS.length - 1);
  assert.equal(directives.size, DIRECTING_METHOD_PRESETS.length - 1);
});

test('King Hu preset uses stillness, spatial reveal, and decisive release without sending his name', () => {
  const method = compileDirectingMethod('king_hu', 'strong');
  assert.ok(method);
  assert.match(method.directive, /still anticipation, brief decisive release, and quiet aftermath/);
  assert.match(method.directive, /architecture, foreground concealment/);
  assert.match(method.directive, /silence, wind, footsteps/);
  assert.doesNotMatch(method.directive, /King Hu|胡金铨/i);
});

test('genre presets compile distinct executable methods without director names', () => {
  const cases = [
    ['james_cameron', /technical or physical cause and effect/, /Cameron|卡梅隆/],
    ['paul_verhoeven', /public image, personal objective/, /Verhoeven|范霍文/],
    ['steven_spielberg', /reactions time to lead spectacle/, /Spielberg|斯皮尔伯格/],
    ['akira_kurosawa', /coordinated escalation/, /Akira|Kurosawa|黑泽明/],
    ['alfred_hitchcock', /audience and supplied characters/, /Hitchcock|希区柯克/],
    ['pang_brothers', /sound-image mismatch/, /Pang|彭顺|彭发/],
    ['christopher_nolan', /parallel goals, causal dependencies/, /Nolan|诺兰/],
    ['stanley_kubrick', /axial symmetry, one-point depth/, /Kubrick|库布里克/],
    ['jiang_wen', /competing versions of events/, /Jiang|姜文/],
    ['quentin_tarantino', /conversational power shifts/, /Tarantino|昆汀/],
    ['kitano', /ordinary stillness, emotional withholding/, /Kitano|北野武/],
    ['koreeda', /daily behavior and shared routines/, /Koreeda|是枝裕和/],
    ['mizoguchi', /Layer doorframes, screens, thresholds/, /Mizoguchi|沟口健二/],
    ['ozu', /low seated eye line/, /Ozu|小津安二郎/],
    ['wes_anderson', /diagrammatic progression/, /Wes|Anderson|韦斯·安德森/],
    ['leone', /Stretch anticipation through repeated looks/, /Leone|莱昂内/],
    ['tarkovsky', /elemental duration/, /Tarkovsky|塔可夫斯基/],
    ['kenji_tanigaki', /continuous pursuit and split-second weight transfers/, /Tanigaki|谷垣健治/],
    ['ning_hao', /escalating misunderstandings/, /Ning|宁浩/],
    ['wuershan', /mythic conflict/, /Wuershan|乌尔善/],
  ] as const;
  for (const [preset, cue, forbiddenName] of cases) {
    const method = compileDirectingMethod(preset, 'strong');
    assert.ok(method);
    assert.match(method.directive, cue);
    assert.doesNotMatch(method.directive, forbiddenName);
  }
});

test('Kenji Tanigaki preset requires full-speed action without slow-motion padding', () => {
  const method = compileDirectingMethod('kenji_tanigaki', 'medium');
  assert.ok(method);
  assert.match(method.directive, /full real-time combat speed/);
  assert.match(method.directive, /do not add pose holds, prolonged windups, theatrical pauses, slow motion, speed ramps/);
  assert.match(method.directive, /camera readability must never slow the choreography/);
  assert.doesNotMatch(method.directive, /brief balance resets/);
  assert.doesNotMatch(method.directive, /Tanigaki|谷垣健治/i);
});

test('martial presets expose distinct amplitude, speed, and effects without actionizing other genres', () => {
  const profiles = Object.entries(MARTIAL_ACTION_DYNAMICS);
  assert.equal(profiles.length, 8);

  const fingerprints = new Set<string>();
  for (const [preset, profile] of profiles) {
    assert.ok(profile.amplitude.trim(), `${preset} amplitude should be explicit`);
    assert.ok(profile.speed.trim(), `${preset} speed should be explicit`);
    assert.ok(profile.effects.trim(), `${preset} effects should be explicit`);
    const fingerprint = `${profile.amplitude}\n${profile.speed}\n${profile.effects}`;
    assert.equal(fingerprints.has(fingerprint), false, `${preset} action profile should be distinct`);
    fingerprints.add(fingerprint);

    const method = compileDirectingMethod(preset as keyof typeof MARTIAL_ACTION_DYNAMICS, 'strong');
    assert.ok(method);
    assert.deepEqual(method.ir.action_dynamics, profile);
    assert.match(method.directive, /Action dynamics: Amplitude —/);
    assert.match(method.directive, / Speed —/);
    assert.match(method.directive, / Effects —/);
    assert.match(method.directive, /must not add or replace[\s\S]*stunts, injuries, supernatural effects/);
  }

  const light = compileDirectingMethod('king_hu', 'light');
  const medium = compileDirectingMethod('king_hu', 'medium');
  const strong = compileDirectingMethod('king_hu', 'strong');
  assert.ok(light && medium && strong);
  assert.doesNotMatch(light.directive, /Speed —|Effects —/);
  assert.match(medium.directive, /Speed —/);
  assert.doesNotMatch(medium.directive, /Effects —/);
  assert.match(strong.directive, /Effects —/);
  assert.ok(light.directive.length < medium.directive.length);
  assert.ok(medium.directive.length < strong.directive.length);

  for (const group of DIRECTING_METHOD_CATALOG.slice(1)) {
    for (const option of group.options) {
      const method = compileDirectingMethod(option.preset, 'medium');
      assert.ok(method);
      assert.equal(method.ir.action_dynamics, undefined, `${option.preset} should not receive a generic fight profile`);
      assert.doesNotMatch(method.directive, /Action dynamics:/);
    }
  }
});

test('directing presets compile method language without sending director names', () => {
  const method = compileDirectingMethod('wong_kar_wai', 'medium');
  assert.ok(method);
  assert.match(method.directive, /subjective, fragmentary memory logic/);
  assert.match(method.directive, /Camera language:/);
  assert.match(method.directive, /must not add or replace plot events/);
  assert.doesNotMatch(method.directive, /Wong|王家卫/i);
  assert.equal(method.ir.transitions.length, 1);
});

test('strength changes the compiled surface while retaining the full audit IR', () => {
  const light = compileDirectingMethod('tsui_hark', 'light');
  const strong = compileDirectingMethod('tsui_hark', 'strong');
  assert.ok(light && strong);
  assert.match(light.directive, /Narrative structure:/);
  assert.doesNotMatch(light.directive, /Transitions:/);
  assert.match(strong.directive, /Transitions:/);
  assert.match(strong.directive, /Sound strategy:/);
  assert.deepEqual(light.ir, strong.ir);
  assert.doesNotMatch(strong.directive, /Tsui|徐克/i);
});

test('directing method enums reject unknown values and none compiles to null', () => {
  assert.equal(isDirectingMethodPreset('none'), true);
  assert.equal(isDirectingMethodPreset('unknown'), false);
  assert.equal(isDirectingMethodStrength('strong'), true);
  assert.equal(isDirectingMethodStrength('extreme'), false);
  assert.equal(compileDirectingMethod('none', 'medium'), null);
});

test('reconstruction options default to conservative off and compile as explicit anonymous guidance', () => {
  const defaults = compileDirectingMethod('king_hu', 'medium');
  const shotOnly = compileDirectingMethod('king_hu', 'medium', {
    shot_reconstruction: true,
    narrative_reconstruction: false,
  });
  const both = compileDirectingMethod('king_hu', 'medium', {
    shot_reconstruction: true,
    narrative_reconstruction: true,
  });
  assert.ok(defaults && shotOnly && both);
  // Compiler-level fallback stays conservative; the request layer defaults shot on.
  assert.deepEqual(defaults.reconstruction, { shot_reconstruction: false, narrative_reconstruction: false });
  assert.deepEqual(shotOnly.reconstruction, { shot_reconstruction: true, narrative_reconstruction: false });
  assert.match(defaults.directive, /Preserve the user's existing shot structure/);
  assert.match(defaults.directive, /Keep the user's supplied narrative order/);
  assert.match(shotOnly.directive, /construct or re-plan the shot sequence/);
  assert.match(shotOnly.directive, /Keep the user's supplied narrative order/);
  assert.match(both.directive, /construct or re-plan the shot sequence/);
  assert.match(both.directive, /reordering, interleaving, delaying, or compressing only existing events/);
  assert.notEqual(both.directive, defaults.directive);
  assert.deepEqual(both.ir, defaults.ir);
  assert.match(both.directive, /keyframe alignment, reference retention/);
  assert.doesNotMatch(both.directive, /King Hu|胡金铨/i);
});
test('camera grammar gives distinctive executable movement fingerprints', () => {
  const cases = [
    ['king_hu', /measured anticipation/, /return to composed space|wider aftermath/, /generic handheld pursuit/],
    ['akira_kurosawa', /group movement|collective intention/, /stable consequence frame/, /isolated coverage of every performer/],
    ['wong_kar_wai', /partial occlusion|reflections/, /subjective acceleration/, /complete emotional resolution/],
    ['christopher_nolan', /causal dependency|causal convergence/, /Recontextualize an existing fact/i, /fake nonlinear order/],
    ['alfred_hitchcock', /point of view/, /delayed reveal/, /immediate threat reveals/],
    ['steven_spielberg', /reaction-first/, /emotional consequence/, /spectacle without an emotional anchor/],
    ['ning_hao', /social misalignment|misunderstanding/, /deadpan reaction/, /random chaotic cutting/],
  ] as const;
  for (const [preset, cue, movement, antiPattern] of cases) {
    const method = compileDirectingMethod(preset, 'strong');
    assert.ok(method?.ir.camera_grammar, `${preset} should expose camera grammar`);
    assert.match(method!.directive, cue);
    assert.match(method!.directive, movement);
    assert.match(method!.directive, antiPattern);
    assert.match(method!.directive, /Camera-movement discipline:/);
    assert.doesNotMatch(method!.directive, /generic cinematic|generic dramatic|generic dynamic/);
  }
});

test('camera grammar stays absent for unprofiled presets', () => {
  const method = compileDirectingMethod('ridley_scott', 'strong');
  assert.ok(method);
  assert.equal(method.ir.camera_grammar, undefined);
  assert.doesNotMatch(method.directive, /Camera grammar:/);
  assert.match(method.directive, /Camera-movement discipline:/);
});


test('official-context input wrapper keeps the user prompt and forbids a custom output section', () => {
  const method = compileDirectingMethod('tsui_hark', 'strong');
  assert.ok(method);
  const prompt = composePromptWithDirectingMethod('Keep the two rivals distinct', method);
  assert.match(prompt, /^Keep the two rivals distinct/);
  assert.match(prompt, /official scenario body only/);
  assert.match(prompt, /Do not output a new section/);
});

test('shot reconstruction never turns a re-cover into a second performance', () => {
  const enabled = compileDirectingMethod('ching_siu_tung', 'strong', {
    shot_reconstruction: true,
    narrative_reconstruction: true,
  });
  assert.match(enabled!.directive, /do not rewind or replay the same completed event as a new event/);
  assert.match(enabled!.directive, /an ongoing exchange may span camera angles or shots/);
  assert.match(enabled!.directive, /the same technique may be used again for a distinct new attack or defense/);
  assert.match(enabled!.directive, /A pose visible in a reference picture is optional staging, not a required beat/);
  assert.doesNotMatch(enabled!.directive, /performed exactly once|stage it at most once/);

  const disabled = compileDirectingMethod('ching_siu_tung', 'strong');
  assert.match(disabled!.directive, /perform this internally BEFORE planning actions or camera coverage/);
  assert.match(disabled!.directive, /Neither small amplitude, slow speed, irregular drift, nor handheld shake is mandatory/);
});
