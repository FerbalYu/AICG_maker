import {
  DIRECTING_METHOD_PRESETS,
  DIRECTING_METHOD_STRENGTHS,
  type ActiveDirectingMethodPreset,
  type DirectingMethodPreset,
  type DirectingMethodStrength,
} from '../shared/directing-method-catalog.js';

import { SCENE_MOTION_DIRECTIVE, composeOfficialOptimizerInput } from './scene-motion-policy.js';
import { COMBAT_CRAFT_DIRECTIVE } from './combat-craft.js';

export { DIRECTING_METHOD_PRESETS, DIRECTING_METHOD_STRENGTHS };
export type { ActiveDirectingMethodPreset, DirectingMethodPreset, DirectingMethodStrength };

export interface DirectingMethodIR {
  narrative_structure: string[];
  temporal_rhythm: string[];
  action_dynamics?: DirectingMethodActionDynamics;
  camera_grammar?: DirectingMethodCameraGrammar;
  staging: string[];
  camera_language: string[];
  transitions: string[];
  sound_strategy: string[];
}

export interface DirectingMethodCameraGrammar {
  shot_selection: string[];
  movement_triggers: string[];
  movement_patterns: string[];
  axis_and_geography: string[];
  lens_distance: string[];
  reveal_strategy: string[];
  cut_triggers: string[];
  reaction_strategy: string[];
  anti_patterns: string[];
}

export interface DirectingMethodActionDynamics {
  amplitude: string;
  speed: string;
  effects: string;
}

export interface DirectingMethodReconstruction {
  shot_reconstruction: boolean;
  narrative_reconstruction: boolean;
}

export interface CompiledDirectingMethod {
  preset: ActiveDirectingMethodPreset;
  strength: DirectingMethodStrength;
  ir: DirectingMethodIR;
  reconstruction: DirectingMethodReconstruction;
  directive: string;
}

function methodIR(
  narrative_structure: string,
  temporal_rhythm: string,
  staging: string,
  camera_language: string,
  transitions: string,
  sound_strategy: string,
): DirectingMethodIR {
  return {
    narrative_structure: [narrative_structure],
    temporal_rhythm: [temporal_rhythm],
    staging: [staging],
    camera_language: [camera_language],
    transitions: [transitions],
    sound_strategy: [sound_strategy],
  };
}

export const MARTIAL_ACTION_DYNAMICS = {
  king_hu: {
    amplitude:
      'Keep preparation restrained and economical, then allow one supplied displacement, strike, dodge, or reveal to open suddenly into a large decisive line before returning to stillness.',
    speed:
      'Hold spatial anticipation, then execute the decisive action as a very short normal-to-fast real-time burst; never stretch the release into prolonged slow motion.',
    effects:
      'Punctuate the release with supported wind, cloth snap, moving shadow, leaves, dust, weapon glint, or exact contact sound only when already present or physically caused by the supplied setting and action.',
  },
  chang_cheh: {
    amplitude:
      'Use broad committed extensions, forceful forward travel, open-chested resistance, and large readable recoil while preserving the exact supplied technique and outcome.',
    speed:
      'Drive at a weighty medium tempo with mounting physical strain, then make each supported impact arrive abruptly and decisively rather than float or glide.',
    effects:
      'Show heavy body recoil, cloth tension, surface vibration, dust, fragments, or weapon vibration only where supplied contact and materials physically justify them; never invent injury or gore.',
  },
  lau_kar_leung: {
    amplitude:
      'Use fully extended but controlled technique: rooted stances, complete limb paths, exact reach, and clearly finished shapes without oversized theatrical flailing.',
    speed:
      'Maintain a measured real-time cadence of technique, response, and a short readable reset; neither rush contact into blur nor prolong it for drama.',
    effects:
      'Keep effects practical and minimal: precise foot placement, breath, cloth tension, grip, body contact, and material-specific object response with no decorative trails or unsupported debris.',
  },
  ching_siu_tung: {
    amplitude:
      'When compatible with the supplied action, expand movement into very large vertical rises, diagonal crossings, long limb or weapon arcs, and buoyant landings across layered depth.',
    speed:
      'Use light rapid acceleration and flowing travel, permit only a brief suspended apex for a supplied leap or turn, then cascade quickly into the next supported movement.',
    effects:
      'Amplify already supplied air, cloth, hair, mist, dust, rain, foliage, or reflections into graceful flow; do not add supernatural energy, flight, or trails unless the user requests them.',
  },
  yuen_woo_ping: {
    amplitude:
      'Vary amplitude deliberately: compact probes and guard changes lead into medium-to-large counters whose complete body mechanics and contact paths remain visible.',
    speed:
      'Alternate a brief readable probe with a rapid real-time reaction-counter chain, using only split-second recovery before the next supplied cause-and-effect beat.',
    effects:
      'Use crisp air displacement, exact contact sounds, prop vibration, and supported environmental reactions to clarify technique; keep embellishment subordinate to body mechanics.',
  },
  kenji_tanigaki: {
    amplitude:
      'Keep most movement compact-to-medium and close to the opponent or obstacle, but let falls, vaults, redirections, and recoveries use the full body whenever those actions are supplied.',
    speed:
      'Perform the supplied chain at continuous full real-time combat speed with immediate redirection and split-second weight transfer; no pose holds, slow motion, speed ramps, or slow final strike.',
    effects:
      'Use short contact shock, rapid cloth and hair response, prop vibration, and physically justified surface fragments or dust; effects must land and clear immediately instead of lingering over the action.',
  },
  tsui_hark: {
    amplitude:
      'Favor large diagonal attacks, sudden foreground-to-background travel, strong body or weapon lines, and explosive changes of level when those movements are compatible with the prompt.',
    speed:
      'Compress setup and release supplied movement in short fast bursts, with forceful direction changes and no decorative pause between camera acceleration and performer action.',
    effects:
      'Use motivated whip blur, foreground wipes, wind pressure, cloth, rain, dust, smoke, sparks, or available particles to extend action direction; never invent fantasy energy or environmental elements.',
  },
  lu_yang: {
    amplitude:
      'Use medium-to-large task-driven movement with committed advances, evasions, level changes, and weapon or obstacle clearance only as supplied by the scene.',
    speed:
      'Maintain fast pressured real-time progression from obstacle to response, allowing only the shortest orientation beat needed to preserve tactical geography.',
    effects:
      'Use grounded rain, mud, dust, cloth drag, sparks from justified hard contact, breath, and surface debris when the supplied environment supports them; avoid ornamental fantasy effects.',
  },
} satisfies Partial<Record<ActiveDirectingMethodPreset, DirectingMethodActionDynamics>>;

export const CAMERA_GRAMMAR: Partial<Record<ActiveDirectingMethodPreset, DirectingMethodCameraGrammar>> = {
  king_hu: {
    shot_selection: ['Begin with a composed wide or medium-wide frame when spatial orientation is part of the tension; move closer only after a supplied change in gaze, intention, or consequence.'],
    movement_triggers: ['Use lateral movement when a subject crosses a threshold or reveals a new spatial relationship; keep preparation still.'],
    movement_patterns: ['Hold measured anticipation, release one short decisive lateral or diagonal movement, then settle into a wider aftermath frame.'],
    axis_and_geography: ['Preserve screen direction and make entrances, exits, and foreground concealment spatially legible.'],
    lens_distance: ['Prefer moderate wide and medium distance over extreme compression so bodies and architecture remain readable.'],
    reveal_strategy: ['Let off-screen movement, architecture, or foreground layers delay the complete reveal without inventing information.'],
    cut_triggers: ['Cut on a completed entrance, glance, or decisive movement; do not fragment the release into arbitrary rapid coverage.'],
    reaction_strategy: ['Use a reaction only when it changes what the viewer knows, then return to composed space.'],
    anti_patterns: ['Avoid generic handheld pursuit, constant rapid cutting, decorative slow motion, and unsupported wire-like movement.'],
  },
  akira_kurosawa: {
    shot_selection: ['Establish conflicting subjects across wide depth before isolating a face or decisive gesture.'],
    movement_triggers: ['Pan with a supplied group movement or weather pressure when it changes collective intention; do not chase every individual.'],
    movement_patterns: ['Move from composed stillness into coordinated lateral or diagonal escalation, then end on a stable consequence frame.'],
    axis_and_geography: ['Use foreground, middle-ground, and background planes to keep factions and movement routes unmistakable.'],
    lens_distance: ['Alternate composed wides with selective compression only when distance or collective pressure is part of the supplied scene.'],
    reveal_strategy: ['Reveal a change in power through group motion, gaze direction, or environmental pressure already present.'],
    cut_triggers: ['Cut when group intention, weather pressure, or a completed action changes—not at every impact.'],
    reaction_strategy: ['Use reactions to show a collective decision or moral shift, not as decorative inserts.'],
    anti_patterns: ['Avoid isolated coverage of every performer, arbitrary whip pans, and spectacle without spatial consequence.'],
  },
  wong_kar_wai: {
    shot_selection: ['Use intimate medium-close or close framing when emotional withholding matters; retain partial bodies and incomplete eyelines.'],
    movement_triggers: ['Move only when attention, memory, or emotional pressure shifts; let stillness carry unspoken information.'],
    movement_patterns: ['Combine held observation with a brief subjective acceleration during an emotional rupture, then leave the feeling unresolved.'],
    axis_and_geography: ['Allow oblique placement and frames within frames while preserving the supplied relationship and screen direction.'],
    lens_distance: ['Favor intimate proximity, selective focus, reflections, and shallow spatial separation without losing identity.'],
    reveal_strategy: ['Use partial occlusion, reflections, and visual echoes to delay emotional information already implicit in the prompt.'],
    cut_triggers: ['Use associative match cuts on gesture, color, texture, or repeated movement only when chronology remains understandable.'],
    reaction_strategy: ['Do not resolve every look with a conventional reaction shot; let silence and withheld response remain visible.'],
    anti_patterns: ['Avoid generic neon styling, constant slow motion, explanatory dialogue, and complete emotional resolution.'],
  },
  christopher_nolan: {
    shot_selection: ['Choose precise inserts for supplied mechanisms, countdowns, or irreversible state changes; use wides to preserve causal geography.'],
    movement_triggers: ['Move or cut when a supplied action changes a causal dependency, time relation, or information state.'],
    movement_patterns: ['Interleave only supplied events that converge through a clear spatial, temporal, or causal relationship.'],
    axis_and_geography: ['Keep timelines, parallel spaces, and object states explicitly trackable across cuts.'],
    lens_distance: ['Use controlled, objective distance for systems and pressure, moving closer only when an existing detail is recontextualized.'],
    reveal_strategy: ['Recontextualize an existing fact or image; never create a new reveal to imitate mystery.'],
    cut_triggers: ['Cut at causal convergence, state change, or a supplied information handoff rather than arbitrary rhythm.'],
    reaction_strategy: ['Use reaction shots when they alter the meaning of an existing event or expose a dependency.'],
    anti_patterns: ['Avoid fake nonlinear order, unexplained time jumps, gratuitous inserts, and invented mechanisms or stakes.'],
  },
  alfred_hitchcock: {
    shot_selection: ['Establish ordinary space and a controlled point of view before isolating the supplied detail that carries menace.'],
    movement_triggers: ['Move when the audience receives or withholds a piece of information; keep the threat off-screen when the prompt permits.'],
    movement_patterns: ['Use controlled observation, point-of-view alignment, a delayed reveal, and a precise reaction rather than shock coverage.'],
    axis_and_geography: ['Maintain a clean relationship between observer, observed subject, and unseen source of pressure.'],
    lens_distance: ['Use measured distance and selective close-ups so an ordinary object can gain significance without changing its identity.'],
    reveal_strategy: ['Create audience knowledge asymmetry from supplied facts; do not add a hidden attacker, secret, or motive.'],
    cut_triggers: ['Cut on a look, discovery, or change in audience knowledge; avoid random shock cuts.'],
    reaction_strategy: ['Prioritize the character or audience reaction that makes an existing detail newly threatening.'],
    anti_patterns: ['Avoid generic horror imagery, immediate threat reveals, arbitrary jump cuts, and explanatory dialogue.'],
  },
  steven_spielberg: {
    shot_selection: ['Use a moving master and reaction-first coverage so a supplied discovery is experienced through the character’s attention.'],
    movement_triggers: ['Reveal or push in only when a gaze, entrance, or emotional objective directs attention toward supplied information.'],
    movement_patterns: ['Move from curiosity through incremental reveal to a clear reaction and emotional consequence.'],
    axis_and_geography: ['Keep eye lines, foreground occlusion, and group reactions connected to an accessible geography.'],
    lens_distance: ['Favor humane medium frames and clean wides, moving closer for reaction rather than empty spectacle.'],
    reveal_strategy: ['Show the reaction before or with the observed element when the supplied scene supports discovery.'],
    cut_triggers: ['Cut from observation to the observed element and back to consequence; do not cut merely to increase excitement.'],
    reaction_strategy: ['Let a supplied character reaction lead the reveal and anchor any scale or wonder.'],
    anti_patterns: ['Avoid spectacle without an emotional anchor, arbitrary crane shots, and invented creatures, family ties, or plot turns.'],
  },
  james_cameron: {
    shot_selection: ['Use readable wides for systems and hazards, then motivated push-ins or reaction close-ups to anchor scale in a human objective.'],
    movement_triggers: ['Move with a supplied machine, hazard, operation, or physical objective; every camera change must clarify cause and consequence.'],
    movement_patterns: ['Establish the system, track escalating pressure in readable stages, and drive toward a decisive supplied payoff.'],
    axis_and_geography: ['Keep people, machinery, environment, and hazards spatially connected so each action has a visible purpose.'],
    lens_distance: ['Favor immersive but legible tracking and moderate wide coverage over disorienting abstraction.'],
    reveal_strategy: ['Reveal scale through connected reactions and operations, not invented technology or missions.'],
    cut_triggers: ['Cut between setup, operation, resistance, and consequence only when those beats exist in the prompt.'],
    reaction_strategy: ['Return to human reaction whenever spectacle risks losing the supplied objective.'],
    anti_patterns: ['Avoid empty spectacle, unmotivated drone views, generic heroic slow motion, and invented machinery or threats.'],
  },
  kenji_tanigaki: {
    shot_selection: ['Keep full bodies, contact points, and recovery paths visible in wide-enough moving coverage; use inserts only to clarify contact.'],
    movement_triggers: ['Match camera speed to supplied performer speed, redirection, fall, or obstacle; never slow choreography for readability.'],
    movement_patterns: ['Use a pursuing moving master with continuous pressure, instantaneous handoffs, and no pose-hold punctuation.'],
    axis_and_geography: ['Preserve screen direction, footwork, reach, and contact geography through every redirection.'],
    lens_distance: ['Prefer close tracking that still contains complete bodies; avoid extreme close-ups that hide mechanics.'],
    reveal_strategy: ['Reveal technique through uninterrupted body mechanics and immediate reaction, not explanatory inserts.'],
    cut_triggers: ['Cut on impact, redirection, or reaction handoff while momentum remains active.'],
    reaction_strategy: ['Keep reactions inside the active movement chain; do not stop for theatrical victory poses.'],
    anti_patterns: ['Avoid slow motion, speed ramps, handheld shake detached from movement, decorative whip pans, and prolonged windups.'],
  },
  ning_hao: {
    shot_selection: ['Use clear medium and wide coverage to expose object, information, and social misalignment before tightening on a deadpan reaction.'],
    movement_triggers: ['Move when a misunderstanding escalates, an object changes hands, or a character notices the wrong fact.'],
    movement_patterns: ['Build from ordinary setup to small misread, compounding interruption, and a clean causal payoff.'],
    axis_and_geography: ['Keep entrances, exits, objects, and handoffs legible so chaos remains causally readable.'],
    lens_distance: ['Favor observational distance, then use a concise close-up for the reaction that punctures the misunderstanding.'],
    reveal_strategy: ['Let mismatched information and adjacent reactions reveal the comic contradiction without adding schemes.'],
    cut_triggers: ['Cut on interruption, object handoff, changed assumption, or consequence—not constant punchline rhythm.'],
    reaction_strategy: ['Use restrained, deadpan reactions as the payoff to a supplied mismatch.'],
    anti_patterns: ['Avoid random chaotic cutting, slapstick escalation, invented criminals, weapons, schemes, or destinations.'],
  },
  jiang_wen: {
    shot_selection: ['Use assertive wides and charged medium frames that let competing versions of a supplied event coexist in the same space.'],
    movement_triggers: ['Move when power, testimony, or attention shifts between supplied subjects; hold when contradiction needs to accumulate.'],
    movement_patterns: ['Build swaggering observation into a forceful reframing or lateral move, then leave the contradiction visible.'],
    axis_and_geography: ['Use bold diagonals and layered positions without losing who acts, watches, or controls the space.'],
    lens_distance: ['Alternate graphic wides with emphatic medium or close framing at a change in authority or interpretation.'],
    reveal_strategy: ['Expose competing readings through juxtaposition of existing looks, gestures, and consequences, not new facts.'],
    cut_triggers: ['Cut on a change in authority, testimony, gaze, or completed gesture.'],
    reaction_strategy: ['Use reactions as counter-statements that complicate a supplied event without rewriting it.'],
    anti_patterns: ['Avoid empty swagger, arbitrary Dutch angles, invented backstory, and confusing contradiction with factual change.'],
  },
};

const METHOD_IR: Record<ActiveDirectingMethodPreset, DirectingMethodIR> = {
  king_hu: {
    narrative_structure: [
      'Reveal the supplied dramatic or tactical tension through observation, entrances, exits, and changing spatial knowledge without adding plot events or motives.',
    ],
    temporal_rhythm: [
      'Shape a still anticipation, brief decisive release, and quiet aftermath rhythm, fitting every phase to the target duration.',
    ],
    staging: [
      'Build layered depth through architecture, foreground concealment, precise screen direction, and controlled reveal while preserving all specified positions and identities.',
    ],
    camera_language: [
      'Favor measured wide or medium coverage, restrained lateral pans or tracks, and spatially legible action rather than excessive close cutting.',
    ],
    transitions: [
      'Motivate cuts with glances, off-screen cues, entrances, and completed actions; fragment movement only when geography remains unmistakable.',
    ],
    sound_strategy: [
      'Use silence, wind, footsteps, cloth movement, and precise contact sounds as rhythmic punctuation; do not invent dialogue, weapons, or music sources.',
    ],
  },
  chang_cheh: {
    narrative_structure: [
      'Emphasize commitment, consequence, physical resolve, and relationships already present in the user prompt without inventing brotherhood, betrayal, or sacrifice.',
    ],
    temporal_rhythm: [
      'Escalate from a firm challenge beat through sustained physical strain to a decisive culmination, without changing the requested outcome.',
    ],
    staging: [
      'Use bold frontal formations, strong body and weapon lines, and heroic isolation while keeping the requested subjects and geography intact.',
    ],
    camera_language: [
      'Favor full-body action clarity, direct push-ins, and motivated low viewpoints that convey resolve without hiding impacts or reactions.',
    ],
    transitions: [
      'Use impact-and-reaction cuts and rhythmic escalation while preserving screen direction and the causal order of movement.',
    ],
    sound_strategy: [
      'Stress breath, footwork, physical impact, material contact, and brief silence after decisive beats; do not add weapons or dialogue.',
    ],
  },
  lau_kar_leung: {
    narrative_structure: [
      'Treat each supplied action as a readable chain of cause, response, technique, and consequence without changing character goals or outcomes.',
    ],
    temporal_rhythm: [
      'Use measured setup, legible exchange, brief reset, and progressive escalation rather than continuous undifferentiated motion.',
    ],
    staging: [
      'Keep stance, reach, balance, footwork, contact points, and distance readable in full-body space; use only environmental objects already supplied.',
    ],
    camera_language: [
      'Prefer stable medium-wide coverage and restrained tracking, adding close inserts only when they clarify a technique or reaction.',
    ],
    transitions: [
      'Cut on completed movement or clear response beats, preserving left-right orientation and physical continuity.',
    ],
    sound_strategy: [
      'Render breathing, foot placement, cloth tension, body contact, and object materials precisely; do not exaggerate unsupported effects.',
    ],
  },
  ching_siu_tung: {
    narrative_structure: [
      'Express the supplied emotional intention through graceful kinetic progression without adding fantasy rules, powers, or story events.',
    ],
    temporal_rhythm: [
      'Alternate buoyant acceleration, suspended instants, and cascading release while maintaining a clear beginning and destination.',
    ],
    staging: [
      'Use vertical planes, diagonal crossings, layered depth, and flowing trajectories; animate fabric, hair, or props only when already present.',
    ],
    camera_language: [
      'Favor gliding crane-like movement, sweeping arcs, parallax, and controlled rotation while keeping subjects recognizable and action readable.',
    ],
    transitions: [
      'Use lyrical motion matches, directional wipes, or motivated whip transitions without breaking keyframe alignment or spatial continuity.',
    ],
    sound_strategy: [
      'Emphasize air displacement, cloth movement, landings, and light material impacts; add supernatural sound only when the prompt supplies it.',
    ],
  },
  yuen_woo_ping: {
    narrative_structure: [
      'Reveal the supplied character intention through challenge, feint, response, counter, and payoff without inventing rivalry or changing the result.',
    ],
    temporal_rhythm: [
      'Construct clear setup-feint-counter-payoff microbeats with brief breathing space between exchanges.',
    ],
    staging: [
      'Keep reach, balance, contact points, body mechanics, and environmental interaction legible; use only people and objects already requested.',
    ],
    camera_language: [
      'Use full-body coverage with motivated tracking and selective inserts that clarify technique rather than obscure it.',
    ],
    transitions: [
      'Cut on reactions or completed phrases, preserving movement direction, timing, and cause-and-effect continuity.',
    ],
    sound_strategy: [
      'Give each contact a material-specific sound and preserve breath and footwork rhythm without inventing dialogue or props.',
    ],
  },
  kenji_tanigaki: methodIR(
    'Execute every supplied action at full real-time combat speed as a compact chain of initiation, pressure, adaptation, and payoff without inventing a fight, opponent, stunt, weapon, or outcome.',
    'Launch immediately and chain all supplied action beats through continuous pursuit and split-second weight transfers; do not add pose holds, prolonged windups, theatrical pauses, slow motion, speed ramps, or a slow final strike merely to improve readability.',
    'Keep complete bodies, rapid footwork, reach, contact points, falls, recoveries, and interaction with only supplied props or obstacles visible in coherent space without making performers wait for the camera.',
    'Use a pursuing moving master or close tracking that matches performer speed, with wide-enough full-body coverage and only instantaneous inserts that clarify contact; camera readability must never slow the choreography.',
    'Cut on impact, immediate redirection, or reaction handoff while momentum is still active, preserving screen direction and continuous body mechanics without holding on completed poses.',
    'Drive a dense staccato cadence from breath, rapid footwork, cloth, grips, object materials, impacts, and environmental contact without adding dialogue, weapons, or exaggerated effects.',
  ),
  wong_kar_wai: {
    narrative_structure: [
      'Use subjective, fragmentary memory logic and emotionally incomplete encounters while preserving the user-specified events and their factual meaning.',
    ],
    temporal_rhythm: [
      'Create elastic subjective time through held pauses, brief accelerated bursts, and recurring visual motifs, all fitted to the target duration.',
    ],
    staging: [
      'Express emotional distance through reflections, foreground layers, partial occlusion, and restrained off-center placement without overriding explicit composition or reference alignment.',
    ],
    camera_language: [
      'Favor intimate camera proximity, selective focus, oblique viewpoints, and restrained slow-shutter or step-print-like motion texture only where subjects and actions remain readable.',
    ],
    transitions: [
      'Use ellipses, associative visual echoes, and motivated match cuts only when cuts are compatible with the requested continuity.',
    ],
    sound_strategy: [
      'Carry subtext with room tone, city ambience, and tactile sounds; use inner monologue only when the user explicitly requests voice-over, and preserve all supplied dialogue verbatim.',
    ],
  },
  tsui_hark: {
    narrative_structure: [
      'Organize the supplied action around decisive conflict beats, rapid reveals, and clear cause-and-effect without adding lore, characters, or plot events.',
    ],
    temporal_rhythm: [
      'Build an escalating rhythm that compresses anticipation and releases it through short, decisive bursts while remaining legible within the target duration.',
    ],
    staging: [
      'Use dynamic ensemble blocking, foreground-to-background crossings, vertical movement, and diagonal energy while preserving identity, geography, and specified positions.',
    ],
    camera_language: [
      'Use wide-angle spatial clarity, forceful push-ins or tracking moves, and motivated high or low viewpoints while keeping action trajectories easy to follow.',
    ],
    transitions: [
      'Favor directional cuts, match-on-action, and motivated whip-pan transitions that preserve screen direction and spatial continuity.',
    ],
    sound_strategy: [
      'Punctuate movement with synchronized cloth, footstep, impact, wind, and environment sounds; do not invent dialogue or move diegetic sound into non-diegetic music.',
    ],
  },
  akira_kurosawa: methodIR(
    'Clarify the supplied moral or tactical conflict through decisions, reactions, and collective movement without inventing factions, loyalties, or outcomes.',
    'Move from observant stillness into coordinated escalation and finish on a concise consequence; let any supplied weather become part of the rhythm.',
    'Arrange individuals and groups across deep planes with strong screen direction, readable formations, and purposeful lateral movement.',
    'Alternate composed wides, selective telephoto compression, and decisive movement-following pans while keeping geography unmistakable.',
    'Cut on changes in group intention, gaze, weather pressure, or completed movement rather than fragmenting action for decoration.',
    'Build rhythm from any supplied wind, rain, footsteps, fabric, weapons, or terrain, using silence around irreversible decisions without adding sources.',
  ),
  mizoguchi: methodIR(
    'Reveal the supplied social constraint or personal consequence through sustained observation without inventing tragedy, status, family duty, or an inevitable fate.',
    'Let each dramatic phase unfold as a complete scene with patient accumulation and a restrained distant aftermath rather than frequent emotional cutting.',
    'Layer doorframes, screens, thresholds, rooms, paths, and groups only when supplied, using lateral depth to show how space contains or separates people.',
    'Favor sustained lateral tracking, crane-like reframing, and detached medium-wide observation that lets blocking complete inside the frame.',
    'Motivate transitions with entrances, exits, crossed thresholds, or completed group movement while preserving chronology and H3 timing.',
    'Preserve dialogue verbatim and use room tone, footsteps, fabric, weather, and distant activity to carry pressure without adding narration or music.',
  ),
  zhang_yimou: methodIR(
    'Express the supplied conflict or emotion through visual order, repetition, and controlled contrast without changing the event or its outcome.',
    'Use ritualized preparation, synchronized development, and a concentrated release, scaled to the requested duration.',
    'Organize available subjects into geometric formations and layered tableaux while preserving exact identities, positions, and reference content.',
    'Favor symmetrical or graphically weighted wides, measured overheads, and restrained push-ins that respect any user-specified palette and composition.',
    'Use color, formation, and directional matches only from supplied visual elements; do not manufacture symbolic objects or crowds.',
    'Coordinate footsteps, fabric, breath, environmental resonance, and any supplied ritual sounds into a clean pulse without inventing music sources.',
  ),
  ang_lee: methodIR(
    'Let the supplied social pressure and emotion emerge through restraint, etiquette, hesitation, and small choices without adding romance, family history, or confession.',
    'Hold quiet observation long enough for micro-reactions to register, then release emotion in one proportionate physical or verbal beat already requested.',
    'Use distance, posture, hands, thresholds, and seating or standing relationships to express pressure while keeping the supplied blocking intact.',
    'Favor calm medium frames, precise reaction close-ups, and gentle reframing that observes rather than announces emotion.',
    'Cut on withheld response, changed eye line, or a completed gesture; avoid montage that changes the factual order of the scene.',
    'Preserve dialogue exactly and emphasize breath, cloth, room tone, and small object contact as emotional evidence without adding inner monologue.',
  ),
  james_cameron: methodIR(
    'Drive the supplied spectacle through a clear human objective and a chain of understandable technical or physical cause and effect without inventing technology, creatures, or missions.',
    'Establish the system, escalate pressure in readable stages, and deliver a decisive payoff with brief recovery inside the target duration.',
    'Keep machinery, environment, hazards, and people spatially connected so every action has a visible purpose and consequence.',
    'Use immersive tracking, motivated push-ins, readable wides, and reaction close-ups that keep large-scale action emotionally anchored.',
    'Cut between setup, operation, failure or resistance, and consequence only when those beats exist in the prompt; preserve continuity and reference retention.',
    'Layer material-specific mechanics, alarms only if supplied, breath, impacts, and environmental pressure into a rising sound architecture without inventing dialogue.',
  ),
  ridley_scott: methodIR(
    'Frame the supplied event as a human action inside a larger, indifferent world without adding mythology, corporate context, or hidden threat.',
    'Use patient environmental establishment, controlled discovery, and a compressed decisive beat rather than constant motion.',
    'Place subjects against monumental architecture, industrial depth, haze, and practical light sources only when those elements are present.',
    'Favor sculpted wides, low or oblique observation, slow searching movement, and tactile inserts that reveal scale and material wear.',
    'Transition through light, smoke, doorways, silhouettes, and spatial discovery while keeping the requested geography and chronology intact.',
    'Emphasize machinery, ventilation, distant activity, surface texture, and low environmental resonance without inventing unseen events.',
  ),
  paul_verhoeven: methodIR(
    'Expose contradictions between the supplied institution, public image, personal objective, and visible consequence without inventing politics, propaganda, corruption, or social context.',
    'Alternate polished certainty or procedural momentum with increasingly undeniable physical consequences, using only actions and outcomes already requested.',
    'Stage supplied crowds, uniforms, screens, products, machinery, bodies, and authority figures in clear public-facing geometry while keeping identities and positions exact.',
    'Contrast frontal promotional clarity, glossy institutional coverage, aggressive wide-lens action, and clinical consequence inserts without sensationalizing unsupported content.',
    'Use broadcast-like inserts or official-image contrast only when media elements are supplied; otherwise preserve chronology and reveal irony through adjacent action and reaction.',
    'Keep supplied announcements or dialogue verbatim and contrast polished ambience with precise mechanical, environmental, or bodily consequence sounds; add no unsupported music or violence.',
  ),
  tarkovsky: methodIR(
    'Let the supplied memory, journey, object, or encounter acquire meaning through patient observation without inventing dreams, spirituality, biography, or philosophical exposition.',
    'Use elemental duration, slow transformation, recurring stillness, and one supported change rather than compressing the sequence into constant plot beats.',
    'Build deep tactile space from supplied water, rain, wind, fire, vegetation, rooms, ruins, or reflective surfaces while keeping subjects and references exact.',
    'Favor slow gliding long takes, patient pivots, reflective compositions, and restrained close observation that allows time and material texture to remain visible.',
    'Use associative echoes between existing objects, elements, and spaces only when compatible with explicit chronology; never scramble H3 timestamps or add symbolic inserts.',
    'Carry supported water, wind, rooms, machinery, footsteps, distant voices, and silence across space without inventing monologue, songs, or supernatural sound.',
  ),
  denis_villeneuve: methodIR(
    'Present the supplied objective with austere clarity and let scale, uncertainty, and consequence carry tension without adding lore or exposition.',
    'Use long controlled anticipation, one or two concentrated changes, and a resonant aftermath rather than dense cutting.',
    'Isolate subjects within large negative space or severe architecture while preserving requested composition and reference roles.',
    'Favor monumental wides, axial movement, slow push-ins, restrained close-ups, and graphic silhouettes with precise spatial continuity.',
    'Use sparse cuts tied to a change in knowledge, scale, or irreversible action; avoid nonlinear rearrangement unless requested.',
    'Build a low-frequency environmental bed, distant mechanical or natural pressure, and selective silence using only supported sound sources.',
  ),
  george_miller: methodIR(
    'Reduce the supplied action to a visually obvious objective, obstacle, response, and payoff without adding pursuers, vehicles, weapons, or destinations.',
    'Escalate speed through short readable phrases, micro-pauses, and increasingly compressed cause-and-effect while retaining a clear finish.',
    'Keep the principal action near the visual center, maintain strong directional flow, and expose mechanical or bodily cause and consequence.',
    'Use centered wide-angle clarity, aggressive but motivated tracking, punch-in reactions, and controlled speed changes without losing orientation.',
    'Cut on action vectors, impacts, and reaction chains, preserving left-right direction and the exact event order.',
    'Synchronize engines or mechanisms only if present, impacts, breath, debris, and rhythmic silence into propulsion without adding unsupported sources.',
  ),
  steven_spielberg: methodIR(
    'Reveal the supplied wonder, danger, or discovery through a character\'s changing attention and emotional objective without inventing family ties, creatures, or plot turns.',
    'Move from curiosity through incremental reveal to a clear emotional or adventurous payoff, giving reactions time to lead spectacle.',
    'Stage discovery through eye lines, foreground occlusion, coordinated group reactions, and accessible geography using only supplied subjects and objects.',
    'Favor motivated moving masters, reaction-first close-ups, gradual reveal pans or push-ins, and clean wides that preserve visual storytelling.',
    'Cut from observation to the observed element and back to consequence, withholding only information already implicit in the prompt.',
    'Use room or environment tone, small anticipatory cues, breath, and a controlled swell in supported sound without inventing dialogue or musical sources.',
  ),
  peter_jackson: methodIR(
    'Shape the supplied journey or confrontation through clear factions, terrain, and progressive stakes without adding companions, armies, mythology, or destinations.',
    'Alternate intimate preparation with expanding scale, then converge on a legible climax and brief emotional consequence.',
    'Map foreground characters, middle-ground action, distant terrain, and any supplied groups into readable layers with coherent movement routes.',
    'Move between intimate character proximity, sweeping terrain reveals, and large-scale wides while protecting reference identity and geography.',
    'Use scale matches, directional movement, and parallel action only among events already supplied, keeping chronology understandable.',
    'Contrast close physical detail with broad environmental resonance and supported group activity, avoiding invented chants, creatures, or weapons.',
  ),
  guillermo_del_toro: methodIR(
    'Treat any supplied fantastical being, object, or place as emotionally meaningful and materially real without inventing species, rules, trauma, or mythology.',
    'Use curious observation, tactile encounter, and an emotionally weighted reveal rather than rushing immediately to spectacle.',
    'Layer human-scale spaces with arches, thresholds, crafted objects, and creature or costume detail only when present in the source material.',
    'Favor deliberate dolly movement, warm-cool depth separation, tactile close details, and compassionate subject-level framing.',
    'Transition through shapes, textures, doorways, and motivated visual echoes without adding symbolic props or changing continuity.',
    'Emphasize breathing, mechanisms, wet or dry textures, fabric, footsteps, and environmental resonance appropriate to supplied materials.',
  ),
  tim_burton: methodIR(
    'Express the supplied outsider emotion through contrast between character and environment without inventing biography, romance, or supernatural rules.',
    'Use storybook setup, awkward or playful pauses, and a concise macabre or tender release that fits the requested event.',
    'Arrange elongated silhouettes, theatrical depth, graphic architecture, and deliberate negative space only from available visual elements.',
    'Favor composed wides, slightly canted or high-low viewpoints, curved tracks, and silhouette-forward lighting while preserving subject identity.',
    'Use graphic shape matches, theatrical reveals, and measured dissolves only when compatible with the requested continuity.',
    'Balance delicate mechanical or domestic sounds, wind, footsteps, and playful-dark rhythm without inventing songs, creatures, or dialogue.',
  ),
  wes_anderson: methodIR(
    'Organize the supplied objectives and relationships into clear diagrammatic progression with dry behavioral contrast without inventing family history, whimsy, labels, or chapter text.',
    'Use precise tableau timing, measured pauses, brisk lateral handoffs, and concise payoffs while fitting every beat to the requested duration.',
    'Stage exact symmetry, centered ensembles, profile movement, layered rooms, and color relationships only from supplied people, objects, sets, and palette.',
    'Favor locked frontal compositions, perpendicular lateral tracking, exact overheads, and crisp push-ins that retain subject identity and spatial clarity.',
    'Use graphic matches, lateral wipes from existing scenery, and clean scene breaks without adding title cards, visible text, or changing chronology.',
    'Coordinate supplied dialogue verbatim with footsteps, doors, object handling, room tone, and restrained rhythmic accents without inventing songs or narration.',
  ),
  alfred_hitchcock: methodIR(
    'Create suspense from the difference between what the audience and supplied characters can observe, never inventing a secret, culprit, danger, or motive.',
    'Delay a known or visually supported reveal through precise anticipation, then deliver the consequence cleanly without arbitrary surprise.',
    'Control doors, corridors, sight lines, foreground obstacles, and significant supplied objects so attention and vulnerability remain legible.',
    'Use subjective point-of-view, reaction shots, controlled push-ins, and exact object inserts to direct knowledge rather than merely decorate.',
    'Follow look-to-object-to-reaction logic and preserve chronology; use match cuts only when the prompt supplies the visual relationship.',
    'Magnify supported footsteps, clocks, doors, breath, room tone, or object handling and use silence to delay release without adding threats.',
  ),
  david_fincher: methodIR(
    'Expose the supplied process, obsession, or uncertainty through exact behavior and evidence without adding clues, crimes, diagnoses, or hidden plans.',
    'Use controlled procedural accumulation, measured repetition, and a precise shift in understanding rather than melodramatic acceleration.',
    'Keep spaces geometrically ordered, movements economical, and object placement consistent so deviations carry meaning.',
    'Favor locked or mechanically smooth frames, restrained focal changes, cool observation, and detailed inserts with stable composition.',
    'Cut on verified information, procedural steps, and behavioral contrast while maintaining the exact causal order.',
    'Use subtle room tone, machinery, keyboards or objects only if present, and low controlled pressure without inventing narration or clues.',
  ),
  christopher_nolan: methodIR(
    'Organize only the supplied events into clear parallel goals, causal dependencies, or subjective time pressure without inventing timelines, twists, or exposition.',
    'Interleave compatible actions by rising urgency, use an explicit visual or sonic anchor, and converge before the requested outcome.',
    'Keep each location, time layer, and group visually distinct through geometry, movement direction, and scale while preserving source relationships.',
    'Combine large-format spatial clarity, purposeful push-ins, practical-feeling action coverage, and concise reaction details.',
    'Cross-cut only events that already coexist or are explicitly linked; preserve each layer\'s internal chronology and H3 timestamps.',
    'Use supported clocks, mechanisms, breath, impact, and tonal pressure as synchronization anchors without adding dialogue or an unsupported score cue.',
  ),
  stanley_kubrick: methodIR(
    'Observe the supplied institution, routine, ambition, or conflict through detached irony and behavioral contradiction without inventing authority, madness, violence, or hidden motives.',
    'Build measured ritual repetition and slow accumulating pressure, then allow only a supplied action or consequence to create the rupture.',
    'Use axial symmetry, one-point depth, formal processions, repeated geometry, and controlled subject spacing while preserving every specified position and reference identity.',
    'Favor static composed wides, slow centered tracking or push-ins, precise zoom-like changes, and restrained wide-lens spatial tension without overriding requested composition.',
    'Use graphic matches, hard ellipses, and formal scene breaks only when supported by existing motifs and chronology; preserve H3 timestamps and causal order.',
    'Emphasize supported room tone, machinery, footsteps, breath, and silence; use music-image contrast only when music is explicitly requested or already supplied.',
  ),
  park_chan_wook: methodIR(
    'Express the supplied desire, control, or reversal through behavior and visual relationships without inventing revenge, erotic context, violence, or secrets.',
    'Use elegant restraint, accumulating sensory detail, and one sharply controlled tonal or physical turn already supported by the prompt.',
    'Stage symmetry, barriers, reflections, and significant supplied objects with exact body placement and deliberate spatial power.',
    'Favor precise lateral movement, formal overheads or profiles, tactile inserts, and composed close-ups without overriding requested composition.',
    'Use object, color, or motion matches only from provided elements and keep any reveal causally grounded.',
    'Heighten breath, fabric, liquid, metal, or domestic detail appropriate to the scene, contrasting silence and impact without inventing acts.',
  ),
  bong_joon_ho: methodIR(
    'Let the supplied situation shift between tension, absurdity, and consequence through character behavior without adding class identity, satire targets, or plot reversals.',
    'Begin with readable routine, introduce a controlled disruption, and allow tone to pivot through consequence rather than random cutting.',
    'Use levels, stairs, thresholds, crowded geometry, and group reactions only when present to make social or physical relationships visible.',
    'Favor clear ensemble masters, motivated reframing, reaction timing, and sudden but legible changes in camera distance.',
    'Cut on tonal contrast, entrance, reaction, or spatial reversal while preserving the supplied event order and identities.',
    'Balance mundane environmental detail with abrupt supported pressure, keeping dialogue verbatim and avoiding invented off-screen causes.',
  ),
  pang_brothers: methodIR(
    'Build fear from anomalies, absences, or supernatural elements already supplied, never inventing a ghost, death, backstory, or curse.',
    'Stretch uncertain observation, introduce small perceptual disruptions, and release through a brief supported manifestation or realization.',
    'Use reflective surfaces, peripheral depth, thresholds, empty zones, and partial occlusion to make ordinary space unstable.',
    'Favor searching subjective movement, unusual focus shifts, surveillance-like distance, and abrupt proximity only when the threat is supported.',
    'Use visual interruptions, blink-like cuts, and sound-led reveals while preserving geography, chronology, and reference identity.',
    'Create sound-image mismatch with supported room tone, distant movement, electrical hum, breath, and sudden silence without inventing voices.',
  ),
  james_wan: methodIR(
    'Turn the supplied threat into a spatially understandable suspense problem without adding demons, victims, lore, or attack events.',
    'Use patient environmental scanning, one or more escalating warnings, and a precisely timed reveal or impact already requested.',
    'Map negative space, doorways, corners, ceilings, and foreground-background relations so the audience can anticipate where danger could appear.',
    'Favor controlled long takes, slow pans or dollies, motivated whip reveals, and wide lenses that keep threat placement readable.',
    'Delay cuts while the viewer searches, then cut on a supported appearance, reaction, or spatial change rather than arbitrary flashes.',
    'Use creaks, room tone, movement, breath, and silence as positional cues, reserving sharp sound emphasis for an actual supplied reveal.',
  ),
  kiyoshi_kurosawa: methodIR(
    'Let the supplied unease emerge from ordinary behavior and an already present anomaly without inventing supernatural explanation, violence, or backstory.',
    'Hold mundane duration, allow a distant or delayed irregularity to persist, and avoid premature payoff or explanatory emphasis.',
    'Place subjects in sparse rooms, corridors, or open zones with unsettling distance and off-screen continuation while preserving exact locations.',
    'Favor static or slowly reframing wides, deep focus, and emotionally neutral observation that lets background change become visible.',
    'Cut after the viewer has registered spatial unease or behavioral change, maintaining quiet continuity rather than shock montage.',
    'Sustain ventilation, traffic, electrical hum, footsteps, and remote activity only when supported, using flat silence without invented voices.',
  ),
  ari_aster: methodIR(
    'Expose the supplied emotional fracture or ritualized behavior through accumulating discomfort without inventing family trauma, cults, symbols, or death.',
    'Use prolonged social or compositional order, subtle repetition, and a slow irreversible emotional shift rather than frequent scares.',
    'Arrange people in rigid tableaux, symmetrical groups, domestic distance, or exposed daylight only as supported by the prompt and references.',
    'Favor composed wides, slow axial movement, overhead geometry, and unflinching reaction holds that preserve visible context.',
    'Use precise visual echoes and delayed reaction cuts only among supplied actions and objects, never creating hidden causal links.',
    'Emphasize uncomfortable room tone, breath, communal or environmental rhythm only if present, and extended silence around social tension.',
  ),
  jordan_peele: methodIR(
    'Build tension from the supplied social interaction, gaze, or contradiction without inventing prejudice, conspiracy, identity exchange, or hidden meaning.',
    'Establish familiar behavior, repeat it with a small supported deviation, and pay off the audience\'s changed understanding clearly.',
    'Use foreground-background observation, group attention, personal-space pressure, and ordinary objects already present as readable tension geometry.',
    'Favor character-led wides, precise reaction close-ups, held eye lines, and sudden reframing that reveals an existing contradiction.',
    'Cut between gaze, observed behavior, and consequence; preserve facts so metaphor never overrides the literal requested event.',
    'Contrast ordinary ambience and dialogue with supported silence, rhythm, or physical detail without inventing coded sounds or off-screen actions.',
  ),
  sam_raimi: methodIR(
    'Drive the supplied horror or action through escalating physical reaction and tonal contrast without inventing monsters, injuries, slapstick events, or props.',
    'Alternate tense setup, rapid subjective assault, brief comic or uncanny recoil, and a clean supported payoff.',
    'Use expressive foreground objects, body reactions, and forceful spatial approach while preserving identities, geography, and requested action.',
    'Favor fast subjective rushes, canted energy, snap zoom-like emphasis, wide-lens proximity, and reaction inserts without sacrificing readability.',
    'Cut on impact, recoil, point-of-view reversal, and exaggerated but causally supported motion, keeping event order intact.',
    'Synchronize whooshes, impacts, breath, object vibration, and abrupt silence to visible action without inventing voices or unseen attackers.',
  ),
  jiang_wen: methodIR(
    'Expose the supplied power struggle through competing versions of events, rhetorical posture, and group reaction without inventing politics, betrayal, or hidden identity.',
    'Use confident buildup, abrupt interruption, comic or dangerous acceleration, and a held consequence that lets ambiguity remain legible.',
    'Arrange speakers, listeners, crowds, tables, streets, or open terrain as shifting power geometry while preserving the supplied roles and setting.',
    'Favor assertive wides, sudden low or high viewpoints, energetic lateral movement, and close reactions that challenge the dominant account.',
    'Cut between claim, counter-reaction, and visible evidence, preserving factual events even when presentation feels unreliable.',
    'Keep dialogue verbatim and use crowd response, footsteps, wind, objects, and abrupt silence to expose shifts in authority without adding slogans.',
  ),
  quentin_tarantino: methodIR(
    'Frame the supplied goals through conversational power shifts, withheld intent, and delayed payoff without inventing crimes, revenge, backstory, or new confrontations.',
    'Alternate sustained tension-building exchanges with brief sudden consequences, preserving every explicit timestamp, event, and requested outcome.',
    'Turn only supplied rooms, tables, vehicles, corridors, props, and character positions into charged social geometry with clear lines of attention and threat.',
    'Favor controlled conversational coverage, composed wides, selective low viewpoints, deliberate push-ins, and concise reaction or object inserts without obscuring geography.',
    'Use chapter-like grouping, associative inserts, or chronology shifts only when the prompt permits them; otherwise keep H3 event order and causal continuity exact.',
    'Preserve supplied dialogue verbatim and build pressure from pauses, room tone, footsteps, object handling, and sudden material impact; add music only when requested.',
  ),
  kitano: methodIR(
    'Expose the supplied tension through ordinary stillness, emotional withholding, and sudden consequence without inventing crime, rivalry, violence, or sentimental explanation.',
    'Hold long calm intervals and dry pauses, then let only a requested action break the stillness briefly before returning to quiet consequence.',
    'Use empty space, blunt separation, lateral distance, and any supplied sea, street, room, or horizon as restrained pressure around the characters.',
    'Favor locked wides or medium frames, sparse frontal observation, and sudden unembellished action coverage without glamorizing unsupported violence.',
    'Cut after dead air, a completed gesture, or a concise consequence, preserving screen direction and resisting explanatory montage.',
    'Use silence, breath, footsteps, traffic, waves only if present, and precise brief impacts; keep dialogue verbatim and add no sentimental score.',
  ),
  koreeda: methodIR(
    'Reveal the supplied relationship through daily behavior and shared routines without inventing family ties, history, secrets, reconciliation, or loss.',
    'Allow ordinary actions, overlapping attention, small interruptions, and quiet emotional accumulation to shape the requested duration.',
    'Use supplied homes, tables, kitchens, doorways, hallways, and group seating as lived-in ensemble space while preserving exact roles and positions.',
    'Favor natural-light observational medium frames, gentle handheld or static reframing, shallow everyday detail, and unforced reaction close-ups.',
    'Move between routines, meals, chores, or pauses only when those actions exist, cutting on changed attention rather than manufactured revelation.',
    'Preserve dialogue exactly and emphasize room tone, utensils, fabric, footsteps, weather, and off-screen household activity only when supported.',
  ),
  ozu: methodIR(
    'Let the supplied relationship or change emerge through everyday ritual, polite exchange, and omission without inventing family structure, nostalgia, conflict, or resolution.',
    'Use calm conversational duration, measured pauses, repeated routines, and quiet aftermath while preserving the requested event order.',
    'Stage subjects at a low seated eye line with frontal conversational geometry, stable household axes, and precise entrances using only supplied space.',
    'Favor fixed low camera positions, straight-on portraits, balanced rooms, and minimal reframing without adding camera motion for emphasis.',
    'Use brief empty-space observations only of existing locations or objects between completed scenes; never add symbolic props or disrupt H3 timestamps.',
    'Preserve dialogue verbatim and carry room tone, clocks, trains, traffic, utensils, footsteps, or wind only when present, leaving silence intact.',
  ),
  leone: methodIR(
    'Clarify the supplied confrontation through gaze, distance, readiness, and visible intention without inventing a duel, outlaw context, weapons, revenge, or a winner.',
    'Stretch anticipation through repeated looks and small physical details, then compress only the requested decisive action into a brief clear release.',
    'Arrange opposing subjects across wide negative space, horizon lines, triangular sight lines, and exact reach or weapon distance only when supplied.',
    'Contrast extreme eye, hand, or object close-ups with expansive wide tableaux and restrained lateral profiles while keeping geography unmistakable.',
    'Cut through look-to-detail-to-opponent logic, lengthening supported tension without changing chronology, action order, or outcome.',
    'Build pressure from silence, wind, breath, leather, cloth, footsteps, mechanisms, or distant ambience only when present; add no dialogue or score cues.',
  ),
  ning_hao: methodIR(
    'Connect only the supplied characters, objects, and goals through escalating misunderstandings and causal collisions without inventing scams, crimes, or coincidences.',
    'Interleave short goal-driven beats, tighten repetition with variation, and converge the existing threads on a clear comic or tense payoff.',
    'Use cramped practical spaces, intersecting routes, foreground obstacles, and significant supplied props to keep each character objective readable.',
    'Favor energetic wide masters, quick motivated reframing, object inserts, and reaction close-ups that preserve spatial cause and effect.',
    'Cross-cut only explicitly simultaneous or causally linked actions, using prop and movement matches without changing chronology.',
    'Build rhythm from dialogue already supplied, footsteps, vehicles or tools if present, object mishaps, and awkward silence without inventing gags.',
  ),
  wuershan: methodIR(
    'Present the supplied mythic conflict through clear vows, factions, trials, or transformations without inventing deities, powers, lore, or prophecy.',
    'Move from ceremonial preparation through escalating spectacle to a decisive emotional or tactical release within the target duration.',
    'Layer ritual space, architecture, formations, creatures, costumes, and symbols only when supplied, keeping faction and subject identity unmistakable.',
    'Combine monumental wides, processional movement, forceful push-ins, aerial geometry, and readable action coverage without overriding reference composition.',
    'Use formation, gesture, symbol, and directional matches only from existing content, preserving H3 timing and causal order.',
    'Coordinate supported ritual sound, armor, creatures, elements, crowd presence, and low ceremonial resonance without adding chants or dialogue.',
  ),
  frant_gwo: methodIR(
    'Drive the supplied science-fiction problem through team roles, engineering dependencies, and visible sacrifice or effort without inventing technology, nations, or missions.',
    'Establish the system, expose a concrete failure or pressure, coordinate responses, and converge on the requested outcome with readable urgency.',
    'Keep people, equipment, interfaces, vehicles, and large infrastructure spatially and causally connected using only supplied elements.',
    'Favor industrial-scale wides, task-focused moving masters, helmet or cabin proximity, and concise technical inserts that remain visually understandable.',
    'Cut across team tasks only when their dependencies are explicit, preserving countdown, geography, and system cause and effect.',
    'Layer supported machinery, radio dialogue verbatim, alarms only if present, breath, impact, and structural resonance into a functional soundscape.',
  ),
  cao_baoping: methodIR(
    'Reveal the supplied moral pressure through impulsive choices, practical consequences, and conflicting needs without inventing crimes, guilt, or social background.',
    'Let ordinary tension accumulate, accelerate through a believable loss of control, and hold on the human consequence rather than a polished climax.',
    'Use real locations, heat, dust, cramped interiors, roads, and uneven personal distance only when supplied to pressure character behavior.',
    'Favor close observational handheld or grounded wides, imperfect reframing, and unglamorous reaction detail while keeping action legible.',
    'Cut on behavioral rupture and consequence, avoiding montage that excuses or sensationalizes events not in the prompt.',
    'Preserve dialogue exactly and emphasize traffic, insects, fans, breath, clothing, and rough material contact appropriate to the supplied environment.',
  ),
  jia_zhangke: methodIR(
    'Observe the supplied person and place as part of visible social or spatial change without inventing biography, commentary, or historical events.',
    'Allow routine actions and environmental duration to remain present, using one understated change or encounter as the temporal center.',
    'Keep bodies embedded in streets, rooms, workplaces, landscapes, signage, and passing activity already present rather than isolating them theatrically.',
    'Favor patient wide or medium-long observation, restrained pans, and occasional lateral travel that lets environment and subject share attention.',
    'Cut when location, routine, or social relation visibly changes, preserving mundane continuity and resisting explanatory montage.',
    'Use authentic supported traffic, machinery, public audio, conversation, wind, and room tone without beautifying or inventing local detail.',
  ),
  bi_gan: methodIR(
    'Let the supplied memory, search, or encounter unfold through associative space and subjective continuity without inventing backstory, dreams, or relationships.',
    'Use drifting duration, gentle temporal echoes, and a return or transformation already implicit in the prompt while preserving factual events.',
    'Connect corridors, streets, rooms, water, light, and moving subjects through continuous spatial handoffs using only supplied locations and motifs.',
    'Favor floating long-take movement, slow pivots, layered reflections, and selective focus that maintains navigable space despite dreamlike texture.',
    'Prefer in-camera passage, motivated occlusion, and visual echoes over hard cuts; never scramble H3 timestamps or reference roles.',
    'Carry supported distant music, water, transit, footsteps, voices, and environmental resonance through space without inventing songs or narration.',
  ),
  lou_ye: methodIR(
    'Express the supplied relationship or personal urgency through proximity, interruption, and unstable attention without inventing romance, betrayal, or private history.',
    'Use breath-level pauses, sudden emotional acceleration, and incomplete recovery while retaining the requested actions and dialogue.',
    'Keep bodies close to real urban or interior obstacles, crossing sight lines and personal boundaries without changing specified positions.',
    'Favor intimate handheld following, partial occlusion, abrupt reframing, shallow focus, and available-light texture while preserving subject recognition.',
    'Cut on emotional rupture, lost sight, touch, or movement into another space, keeping chronology and relationship facts intact.',
    'Preserve dialogue verbatim and emphasize breath, traffic, rain, room noise, fabric, and physical proximity supported by the scene.',
  ),
  lu_yang: methodIR(
    'Drive the supplied mission or confrontation through immediate objectives, compromised identity, and tactical consequence without inventing organizations, conspiracies, or orders.',
    'Move quickly from task setup to obstacle-response chains, insert brief character pressure, and finish on the requested result.',
    'Use alleys, interiors, rooftops, formations, weapons, and routes only when supplied, keeping tactical geography and identity readable.',
    'Combine kinetic tracking, wide-angle proximity, crisp full-body action, and selective reaction close-ups without losing screen direction.',
    'Cut on tactical decisions, movement handoffs, and completed strikes or actions, preserving chronology and reference alignment.',
    'Coordinate supported footsteps, armor, blades, mechanisms, weather, breath, and terse dialogue exactly without inventing equipment.',
  ),
  john_woo: {
    narrative_structure: [
      'Cross-cut only the opposing or parallel intentions already present, using emotional tension without inventing relationships, loyalties, or plot reversals.',
    ],
    temporal_rhythm: [
      'Move from calm pre-action ritual into accelerated action and a suspended decisive beat, scaled to the target duration.',
    ],
    staging: [
      'Use dual blocking, crossing lines of movement, and mirrored positions only when compatible with the supplied subjects and setting.',
    ],
    camera_language: [
      'Favor purposeful tracking, telephoto compression, decision close-ups, and selective slow-motion accents without obscuring action geography.',
    ],
    transitions: [
      'Use parallel montage and match-on-action to connect intention and consequence while preserving the specified event order.',
    ],
    sound_strategy: [
      'Contrast precise action sounds with held silence and restrained score; do not add weapons, dialogue, or symbolic animals.',
    ],
  },
  johnnie_to: {
    narrative_structure: [
      'Reveal only the supplied intentions through spatial choices, waiting, and reaction without adding crime context, hidden plans, or new threats.',
    ],
    temporal_rhythm: [
      'Use extended procedural anticipation, sudden concise action, and quiet consequence rather than constant escalation.',
    ],
    staging: [
      'Arrange ensemble geometry, zones, lines of sight, and controlled off-screen space while preserving all supplied identities and locations.',
    ],
    camera_language: [
      'Favor stable wide frames, selective reframing, and controlled pans that let blocking and timing create tension.',
    ],
    transitions: [
      'Cut when spatial relationships or knowledge change, keeping geography and cause-and-effect transparent.',
    ],
    sound_strategy: [
      'Use footsteps, ambient hum, mechanical rhythms, distant cues, and purposeful silence; do not invent dialogue or off-screen events.',
    ],
  },
};

type DirectingMethodTextField = Exclude<keyof DirectingMethodIR, 'action_dynamics' | 'camera_grammar'>;

const FIELD_LABELS: Record<DirectingMethodTextField, string> = {
  narrative_structure: 'Narrative structure',
  temporal_rhythm: 'Temporal rhythm',
  staging: 'Staging',
  camera_language: 'Camera language',
  transitions: 'Transitions',
  sound_strategy: 'Sound strategy',
};

const FIELDS_BY_STRENGTH: Record<DirectingMethodStrength, DirectingMethodTextField[]> = {
  light: ['narrative_structure', 'camera_language'],
  medium: ['narrative_structure', 'temporal_rhythm', 'staging', 'camera_language'],
  strong: [
    'narrative_structure',
    'temporal_rhythm',
    'staging',
    'camera_language',
    'transitions',
    'sound_strategy',
  ],
};

const STRENGTH_RULES: Record<DirectingMethodStrength, string> = {
  light: 'Apply sparingly: use no more than two compatible cues as subtle accents.',
  medium: 'Apply as a clear secondary creative layer while the original user intent remains dominant.',
  strong: 'Make all compatible method cues prominent throughout the short sequence, without overriding protected input facts.',
};

const CAMERA_FIELDS_BY_STRENGTH: Record<DirectingMethodStrength, (keyof DirectingMethodCameraGrammar)[]> = {
  light: ['shot_selection', 'movement_triggers'],
  medium: ['shot_selection', 'movement_triggers', 'movement_patterns', 'axis_and_geography', 'cut_triggers'],
  strong: [
    'shot_selection',
    'movement_triggers',
    'movement_patterns',
    'axis_and_geography',
    'lens_distance',
    'reveal_strategy',
    'cut_triggers',
    'reaction_strategy',
    'anti_patterns',
  ],
};

export function isDirectingMethodPreset(value: unknown): value is DirectingMethodPreset {
  return typeof value === 'string' && DIRECTING_METHOD_PRESETS.includes(value as DirectingMethodPreset);
}

export function isDirectingMethodStrength(value: unknown): value is DirectingMethodStrength {
  return typeof value === 'string' && DIRECTING_METHOD_STRENGTHS.includes(value as DirectingMethodStrength);
}

export function compileDirectingMethod(
  preset: DirectingMethodPreset,
  strength: DirectingMethodStrength = 'medium',
  reconstruction: Partial<DirectingMethodReconstruction> = {},
): CompiledDirectingMethod | null {
  if (preset === 'none') return null;
  const baseIr = METHOD_IR[preset];
  const actionDynamics = MARTIAL_ACTION_DYNAMICS[preset as keyof typeof MARTIAL_ACTION_DYNAMICS];
  const cameraGrammar = CAMERA_GRAMMAR[preset as keyof typeof CAMERA_GRAMMAR];
  const ir: DirectingMethodIR = {
    ...baseIr,
    ...(actionDynamics ? { action_dynamics: actionDynamics } : {}),
    ...(cameraGrammar ? { camera_grammar: cameraGrammar } : {}),
  };
  const resolvedReconstruction: DirectingMethodReconstruction = {
    shot_reconstruction: reconstruction.shot_reconstruction ?? false,
    narrative_reconstruction: reconstruction.narrative_reconstruction ?? false,
  };
  const methodLines = FIELDS_BY_STRENGTH[strength].flatMap((field) =>
    ir[field].map((item) => `${FIELD_LABELS[field]}: ${item}`),
  );
  const actionFields = strength === 'light' ? ['amplitude'] : strength === 'medium' ? ['amplitude', 'speed'] : ['amplitude', 'speed', 'effects'];
  const actionDynamicsLine = actionDynamics
    ? `Action dynamics: ${actionFields.map((field) => `${field[0].toUpperCase()}${field.slice(1)} — ${actionDynamics[field as keyof DirectingMethodActionDynamics]}`).join(' ')}`
    : null;
  const cameraGrammarLine = cameraGrammar
    ? `Camera grammar: ${CAMERA_FIELDS_BY_STRENGTH[strength].flatMap((field) => cameraGrammar[field].map((value) => `${field.replaceAll('_', ' ')} — ${value}`)).join(' ')}`
    : null;
  const reconstructionLines = [
    resolvedReconstruction.shot_reconstruction
      ? 'Shot reconstruction: Act as the director and construct or re-plan the shot sequence from only the supplied facts. If the prompt has no shots, create a concise H3-compatible shot progression; if it already has shots, may reorder, merge, or retime coverage, camera positions, and motivated cuts to express this method. For first-and-last-frame inputs, re-plan movement and coverage inside one continuous shot by default; the reconstruction checkbox is not an explicit request for cuts, so add cuts only when the original user prompt explicitly requests them. Preserve every supplied event, identity, relationship, dialogue, keyframe, reference retention, duration, and ratio. Re-cutting is presentation only: do not rewind or replay the same completed event as a new event. During active combat, an ongoing exchange may span camera angles or shots, and the same technique may be used again for a distinct new attack or defense; no exactly-once technique limit applies. A pose visible in a reference picture is optional staging, not a required beat: use it where it serves the supplied action or keep the picture as appearance-only reference. Do not insert an unrequested pose demonstration followed by a halt or reset.'
      : 'Shot reconstruction: Preserve the user\'s existing shot structure and do not invent a new shot plan.',
    resolvedReconstruction.narrative_reconstruction
      ? 'Narrative reconstruction: Re-tell the supplied material from this method\'s point of view by reordering, interleaving, delaying, or compressing only existing events and information. Do not add facts, motives, characters, relationships, dialogue, props, locations, outcomes, or unsupported reveals.'
      : 'Narrative reconstruction: Keep the user\'s supplied narrative order and information release; do not restructure the story.',
  ];
  const directive = [
    SCENE_MOTION_DIRECTIVE,
    COMBAT_CRAFT_DIRECTIVE,
    STRENGTH_RULES[strength],
    ...reconstructionLines,
    ...(actionDynamicsLine ? [actionDynamicsLine] : []),
    ...(cameraGrammarLine ? [cameraGrammarLine] : []),
    ...methodLines,
    'Camera-movement discipline: Every move must be motivated by supplied subject movement, a change in attention, spatial information, emotional pressure, power, or a physical obstacle. Do not add a generic push-in, orbit, drone view, handheld shake, whip pan, or slow motion merely because it sounds cinematic. State movement type, amplitude, and speed only when they clarify the supplied action.',
    'Reconstruction and method boundary: this layer may reshape presentation, shot coverage, timing, viewpoint, supplied physical-performance amplitude and speed, staging, camera movement, transitions, supported physical or optical effects, and sound emphasis only. It must not add or replace plot events, backstory, identities, relationships, dialogue, visible text, props, locations, stunts, injuries, supernatural effects, reference-image content, requested composition, keyframe alignment, reference retention, target duration, or ratio. For first-and-last-frame inputs, preserve the exact opening and ending frames; the reconstruction checkbox alone is not permission to add cuts, and one continuous shot remains the default unless the original user prompt explicitly requests cuts. If a cue conflicts with the user prompt, exact keyframes, reference retention, target duration, or H3 schema, drop that cue.',
  ].join('\n');

  return { preset, strength, ir, reconstruction: resolvedReconstruction, directive };
}

export function composePromptWithDirectingMethod(
  contentPrompt: string,
  method: CompiledDirectingMethod,
) {
  const header = 'Directing-method guidance for the prompt compiler:';
  const closing =
    'Compile compatible reconstruction and method cues into the official scenario body only. Do not output a new section, the preset id, or this guidance verbatim.';
  // 官方 Context-IR 输入有 7000 字符上限，导演指令本身可能就占 5000+，所以场景/工艺边界
  // 按预算逐级让位：先给两条边界，再只留场景边界，最后只留用户提示词与导演指令。
  return composeOfficialOptimizerInput(contentPrompt, [
    [SCENE_MOTION_DIRECTIVE, COMBAT_CRAFT_DIRECTIVE, header, method.directive, closing],
    [SCENE_MOTION_DIRECTIVE, header, method.directive, closing],
    [header, method.directive, closing],
  ]);
}
