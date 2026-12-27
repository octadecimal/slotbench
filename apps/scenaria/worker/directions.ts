import type { ApprovedBreakdown, Region } from '../../../libs/scenaria/contracts/index.ts';
import { completionWords, framePhrase as namedFrame } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { fillWords } from '../../../libs/scenaria/provider/workflows.ts';
import type { FillLayer } from '../../../libs/scenaria/splits/saved.ts';
import type { Subject } from './build-art.ts';

const genericProp = /^(?:(left|right)\s+)?(?:subject|prop)$/i;

// FLUX paints whatever a prompt mentions, including things it is told to omit.
// Split the concept text into a setting, a frame finish and one object per
// side, then give each layer only the part it should paint.
//
// One rule decides every split: words leave the setting only when they clearly
// name a concrete object and its place, or the reel frame. Anything uncertain
// stays in the setting exactly as the artist wrote it.
const words = (list: string) => list.trim().split(/\s+/).join('|');

const places = words(`
  abbey airport alley alleyway amphitheater aquarium archipelago arena armory armoury autumn avenue backdrop background backyard bakery balcony
  ballroom bank barracks basin battlefield bay bayou bazaar beach bog cafe camp campsite canal canyon carnival casino catacomb cathedral cave cavern
  cemetery chamber chapel church cinema circus citadel city cityscape clearing cliff cloister cloud coast coastline colosseum conservatory corridor
  countryside court courthouse courtyard cove crater creek crypt dawn delta desert dock dreamscape dune dungeon dusk environment evening exterior
  factory fairground farm fen field fjord floor fog forest fortress foundry galaxy gallery garden glacier glade gorge graveyard greenhouse ground
  grounds grove gulch hall hallway hangar harbor harbour haze highland hill hillside hollow horizon inn interior island jungle kingdom kitchen
  laboratory lagoon lake land landscape lane library lobby lodge lounge manor mansion market marketplace marsh meadow mesa mine mist moon moonscape
  moor mountain museum nebula night oasis observatory ocean orchard outback palace park parlor path paving peak peninsula pier plain planet plateau
  plaza pond pool port prairie quarry racetrack railway rain rainforest range ravine realm reef reservoir restaurant ridge river riverbank road
  rooftop room ruin saloon sand savanna scene scenery sea seabed seascape seashore setting shore shoreline sky skyline snow spaceport spring square
  stable stadium station steppe storm stream street studio summer sunrise sunset surf swamp tavern temple terrace terrain theater theatre tomb town
  trail treetop trench tundra tunnel twilight undergrowth valley vault veranda villa village vineyard volcano wasteland water waterfall wetland
  wharf wilderness winter wood woodland woods workshop yard`);
// These set a scene that contains objects, but can also be small enough for a prop.
const interiors = words(`
  bar cabin carriage castle club concept cottage deck den design dojo game house igloo lair nest pagoda ship shop shrine slot store tent theme train
  treehouse world`);
const features = words(`
  arch boat bridge building column door doorway frame gate level palm pillar pine planet pyramid rail reel road row ship spire stair staircase star
  step sun tower tree wall window`);
// What an object is made with, wears or holds. "A clock with a cracked face"
// is one object; "a courtyard with a clock" is a place and an object.
const parts = words(`
  antenna arm armor back band base beak bell bezel blade blossom body bottom bow branch brim cap chain claw collar cord crack crest crown crystal
  cuff dew dial dome drop edge engraving eye eyepiece face fan feather feet fin finish flame flower foot fringe fur gear gem glaze glow grip hair
  hand handle hat head helmet highlight hinge horn inlay jewel label leaf leaves leg lens lid light mane mask motif mouth neck necklace nose number
  orb ornament paint panel pattern peak pedestal petal plinth rim ring robe roof root rope ruby scale scarf shade shell shield smoke spear spike
  spout staff stand stem strap string stripe stud sword tail tassel thorn tip top trim tripod tube tusk veil wheel wick window wing`);
const materials = words(`
  acrylic alabaster amber amethyst basalt brass bronze ceramic chrome clay copper coral crystal ebony emerald enamel glass gold golden granite iron
  ivory jade lacquer leather limestone marble metal oak obsidian onyx pearl porcelain ruby sandstone sapphire silver steel stone turquoise wood
  wooden`);
const colors = words('beige black blue brown crimson cyan gray green grey indigo orange pink purple red scarlet teal violet white yellow');
const adjectives = words(`
  ancient antique big bright broad cold crisp dark deep elegant fine giant glossy grand great heavy high huge large light little long low massive
  matte mossy narrow old ornate pale plain plump polished rectangular rough round rusty sculptural shiny short simple slim small smooth soft square
  sturdy tall thick thin tiny warm weathered wide`);

const article = '(?:an?|one|the)';
const newObject = `(?:${article}|two|twin|matching|paired) `;
const reelFrame = '(?:(?:reel |picture )?frame|reels?|grid|opening)';
const ofFrame = `(?: (?:of|beside|near|next to) (?:the )?(?:${reelFrame}|scene|image|picture|screen))?`;
const side = '(?:the )?(?:(?:far|upper|lower|top|bottom)[ -])*(left|right)(?: (?:side|corner|edge|foreground))?';
const prepositions = 'against|at|atop|before|behind|below|beside|between|beyond|by|close to|in|inside|near|next to|on|over|to|under|upon';
const carrying = 'carrying|holding|showing|wearing';
const eachSide = '(?:the )?(?:(?:each|either|both|opposite) (?:(?:far|upper|lower) )?(?:sides?|corners?|ends?)|(?:lower|bottom|front) corners?'
  + '|left and (?:the |on the )?right(?: sides?)?)';
const stays = 'stands|sits|rests|lies|(?<=s |(?<!speci)men )(?:stand|sit|rest|lie)';
const posture = `(?:${stays}|is|are)`;
// A position ends its phrase. "To the left through a village" is a route.
const phraseEnd = `(?=$|[,.!?:)]| (?:and|with|while|holding|wearing|${posture})\\b)`;
const anySide = side.replace('(left|right)', '(?:left|right)');
const onePerSide = `[.;:,]? one (?:on|at|to) ${anySide}${ofFrame},? (?:and |while )?(?:the other|one|another) (?:on|at|to) ${anySide}${ofFrame}`;
const position = new RegExp(`(?:${onePerSide}|(?:,? one)?,? \\b(?:(?:on|at|to|in) (?:${eachSide}|${side})${ofFrame}`
  + `|(?:beside|near|next to) the (?:reel )?(?:frame|reels)|(?:flank|guard)(?:s|ing)? (?:the )?(?:[\\w-]+ ){0,3}?(?:frame|reels?|opening|scene|sides?)))${phraseEnd}`, 'gi');
const sideLead = new RegExp(`(?:^|, (?:and )?| and |,? with )(?:(?:the )?(left|right)(?:: | (?:prop|subject|side|object)(?:: | (?:is|being|has|shows) | (?=${article} )))|(?:on|at|to|in) ${side}${ofFrame}(?:, | (?=(?:${article}|there|${posture}) )))`, 'gi');

const exclusion = /^(?:no|without|remove)\b/i;
// Ends a list of things to avoid: "logos", "or numbers", "cars and signs".
const avoided = /^(?:(?:and|or|nor) )?(?:[\w-]+ and )?(?![\w-]*light$)[\w-]+$|\b(?:or|nor)\b|^(?:[\w-]+ )?(?:buttons?|icons?|labels?|lettering|letters|logos?|menus?|numbers?|signage|signs?|symbols?|text|watermarks?|words)$/i;
const command = /^(?:and )?(?:add|arrange|cent(?:er|re)|include|keep|place|position|put|set|show|use)\b ?/i;
const placementCommand = /^(?:arrange|cent(?:er|re)|place|position|put)\b/i;
const stageCommand = /^(?:place|put|set) (?:the |this )?(?:scene|game|action|reels?|it)\b.*? (?=in |on |at )/i;
const link = / (?:with|featuring|has|have|contains?|containing|flanked by) /i;
const count = /^(?:two|twin|paired|matching|(?:a )?(?:match(?:ed|ing) )?pair of) /i;
const countedPair = /(?:^(?:and )?| (?:with|and|featuring) )((?:two|twin|(?:a )?(?:match(?:ed|ing) )?pair of) .+)$/i;
const lighting = /\b(?:light|sunlight|moonlight|lighting|illumination|shadows?|glow|highlights?|lit)\b/i;
const preposition = / (?:of|in|on|at|to|by|with|from|for|into|onto|under|over|above|behind|beneath|between|beside|around|across|along|through|near|past|amid|during|inside|atop|upon|against|beyond|overlooking|featuring|that|which|where|made|holding|wearing|carrying|showing|standing|sitting|resting|perched|mounted) .*$/is;
const motion = /\b(?:turning|curving|winding|leading|falling|flowing|running|bending|veering|drifting|sweeping|stretching|rising|facing|looking|pointing|leaning|going|heading|fading|moving)$|\b(?:(?:sun|moon) sets|rises?|shines?|falls|flows?|runs|grows?|climbs?|drifts?|hangs?|glows|looms?|leads|fades)(?: (?:up|down|away|by|slowly|softly))?$/i;
const pronoun = /^(?:one|(?:the |an)?other(?: one)?|it|them|they|each|both|this|that|these|those|something|everything)$/i;

const size = /\b\d{1,2}(?: ?[×x] ?| by )\d{1,2}\b|\b\d{1,2}:\d\b/gi;
const frameNoun = /(?<![\p{L}\p{N}-])(?:(?:reel|picture) )?frame(?: rails)?(?![\p{L}\p{N}-])/iu;
const builtFrame = /\b(?:window|door|doorway|gate|mirror|bed|roof|loom|bicycle|climbing) $/i;
const frameStyle = /\b(?:arched|ornate|decorative|rectangular|carved|engraved|gilded|lacquered|wooden|metal|golden)\b/i;
const frameMaterial = new RegExp(`\\b(?:${materials})[.!?]?$`, 'i');
const pairedMaterials = new RegExp(`\\b(${materials}) and (?=(?:${materials})\\b)`, 'gi');
const frameOrnament = /^(?:[\p{L}\p{N}'’-]+ ){0,4}(?:beading|beads|carvings?|crests?|filigree|gears?|gems?|inlays?|jewels|moldings?|motifs?|ornaments?|portholes?|reliefs?|scrollwork|studs?|trim)\b/iu;
const relation = /\b(?:beside|near|next|in|on|at|to|for|from|through|into|against|over|above|beneath|under|around|between|and|or)\b/i;
const aroundFrame = new RegExp(` (?:clearly |visibly )?(?:above|against|around|behind|below|beneath|beside|between|beyond|in|inside|near|next to|of|on|outside|under`
  + `|flanking|separated? from|away from) (?:the )?${reelFrame}\\b(?! of)`, 'gi');
const underSubjects = / (?:under|around|between|behind|beneath) (?:all|both|each|every) (?:(?:two|three|four|separate) )?(?:statues?|props?|objects?|subjects?)\b/gi;
const spacing = /\b(?:clean|clear|empty) (?:gaps?|margins?|space|separation) (?:around|between|from|for|on|under)\b/i;
// Notes on layout rather than on what to paint.
const layoutNote = new RegExp([
  '^(?:and )?(?:no|without|leave|remove|zoom|separate (?:both|the))\\b',
  '\\b(?:reels?|slot symbols?|props?|foreground (?:objects?|subjects?)|(?:both|all) (?:(?:two|three|four|of|the|complete|separate|their) )*(?:statues|objects|subjects|bases))\\b',
  '\\b(?:four|top|bottom|side|lower|upper|continuous|complete|uninterrupted) (?:[\\w-]+ ){0,2}(?:rails?|crossbars?|bars?|sill)\\b',
  '\\b(?:its|empty|clear|central|rectangular|frame|\\d+ ?[×x] ?\\d+) opening\\b|\\bopening .*\\bframe\\b',
  '^the (?:reel |picture )?frame\\b(?! of)|\\band frame\\b|^(?:clearly |visibly )?separated? from\\b|^in the (?:middle|cent(?:er|re))$',
  '\\b(?:full|crisp) silhouettes?\\b|\\b(?:image|painting) edges?\\b|\\binside the (?:image|painting)\\b|^(?:an? )?(?:open|empty|freestanding)$',
].join('|'), 'i');
const frameGeometry = /\b(?:opening|aperture|grid|rails?)\b/i;
const artStyle = new RegExp(`\\b(?:(?!(?:an?|and|or|in|of|on|to|the|with|its|this|that) |(?:${materials}|${colors}) style)[\\p{L}-]{1,30} ){1,2}style\\b(?! of)`
  + '|\\b[\\p{L}]{1,30}-styled?\\b|\\b(?:polished )?cartoon(?:y|ish)?(?: realism)?\\b|\\b(?:ukiyo-e|watercolou?r|gouache|pixel[ -]art|ink[ -]wash|low[ -]poly'
  + '|photo-?realis(?:m|tic)|art (?:deco|nouveau)|screen[ -]print|oil painting|comic[ -]book|anime|claymation|paper[ -]cut)\\b', 'iu');

type Side = 'left' | 'right';
type Props = Record<Side | 'pair' | 'beside', string | undefined>;
const full = ({ left, right, pair }: Props) => !!pair || (!!left && !!right);
const noun = (list: string) => new RegExp(`(?:^|[ -])(?:${list})(?:e?s)?$`, 'i');
const placeNoun = noun(places), interiorNoun = noun(interiors), featureNoun = noun(features), partNoun = noun(parts), adjective = noun(adjectives);
const placeWord = new RegExp(`\\b(?:${places})(?:e?s)?\\b`, 'i');
const describes = new RegExp(`(?:^|[ -])(?:${adjectives}|${materials}|${colors}|[\\w-]{3,30}(?:ed|ous|ful|less))$`, 'i');
const headNoun = (text: string) => clauses(text.trim().replace(/[.!?]+$/, ''))[0]!.replace(preposition, '');
const isPlace = (text: string) => placeNoun.test(headNoun(text));
const setsPlace = (text: string) => isPlace(text) || interiorNoun.test(headNoun(text));
const isPart = (text: string) => partNoun.test(headNoun(text)) || partNoun.test(headNoun(text.replace(/^.* and /i, '')));

function layoutDetail(text: string) {
  return placementCommand.test(text) || spacing.test(text) || layoutNote.test(text) || (frameGeometry.test(text) && text.search(size) >= 0);
}

// Commas between adjectives do not end a phrase: "a tall, weathered lantern".
function clauses(text: string) {
  const result: string[] = [];
  let open = false;
  for (const clause of text.split(/,(?: |$)/)) {
    if (open && clause && !new RegExp(`^(?:and |with |featuring |${newObject})`, 'i').test(clause)) result[result.length - 1] += `, ${clause}`;
    else result.push(clause);
    const last = clause.split(' ').slice(-4);
    open = describes.test(clause) && (last.length < 3 || last.some(word => /^(?:an?|one|the|two|with)$/i.test(word)));
  }
  return result;
}

const irregular: Record<string, string> = {
  men: 'man', women: 'woman', children: 'child', people: 'person', geese: 'goose', mice: 'mouse', feet: 'foot', teeth: 'tooth', dice: 'die',
  cacti: 'cactus', sarcophagi: 'sarcophagus', atlases: 'atlas', canvases: 'canvas', knives: 'knife', wives: 'wife', lives: 'life',
};
// The first ending that matches applies.
const endings: [RegExp, string][] = [
  [/ss$|us$|^(?:atlas|canvas|christmas|gas|axis|chrysalis|ibis|iris|oasis|tennis|anubis|osiris)$|(?:abdo|speci|regi|\bo|sta)men$/i, '$&'], [/men$/i, 'man'], [/^(were?wol|wol|el|shel|cal|hal|lea|shea|thie|loa|scar|hoo|dwar)ves$/i, '$1f'],
  [/^(cook|gen|zomb|pix|t|p)ies$/i, '$1ie'], [/ies$/i, 'y'], [/(cact|octop|walr|hippopotam)uses$/i, '$1us'],
  [/(potat|tomat|her|torped|volcan)oes$/i, '$1o'], [/(ss|sh|ch|x|zz)es$/i, '$1'], [/s$/i, ''],
];
function singular(plural: string) {
  const last = plural.replace(/^.*-/, '');
  const [ending, replacement] = endings.find(([pattern]) => pattern.test(last)) ?? [/$/, ''];
  return plural.slice(0, plural.length - last.length) + (irregular[last.toLowerCase()] ?? last.replace(ending, replacement));
}
const isPlural = (word: string) => singular(word) !== word;

// The object that a position refers to, without its verb or instructions.
function objectName(text: string, plural = false) {
  const name = text.trim().replace(/^(?:(?:and|with|featuring|there (?:is|are)|just|only|exactly) )+/i, '')
    .replace(/^((?:an?|one|the) )separate /i, '$1').replace(/^separate /i, '')
    .replace(/^\p{Lu}(?=\p{Ll}| (?!\p{Lu}{2}))/u, first => first.toLowerCase()).replace(/[,.!? ]+$/, '');
  const subject = headNoun(name);
  if (!/[\p{L}\p{N}]/u.test(subject) || pronoun.test(name) || motion.test(subject) || lighting.test(subject) || adjective.test(subject)
    || isPlace(name) || layoutDetail(name) || / (?:where|while|as) |\b(?:left|right|each side|frame)\b/i.test(name)
    || (/ and /i.test(subject) && placeWord.test(subject))) return;
  // Without an article, a clause such as "mist drifts" can look like an object.
  if (!plural && !/^(?:an?|one|the) /i.test(name)
    && (placeWord.test(subject) || (/^\w+ing /i.test(subject) && !isPlural(subject.replace(/^.* /, ''))))) return;
  return name;
}

// Both sides share the identity of a matched pair. Each prop paints one of it.
function pairMember(text: string, placed: boolean) {
  const phrase = text.trim().replace(/[,.!? ]+$/, '');
  const counted = count.test(phrase);
  const single = /^(?:an?|one) /i.test(phrase) && !counted;
  if (single) return placed ? objectName(phrase) : undefined;
  const plural = objectName(phrase.replace(count, '').replace(/^(?:(?:the|separate|distinct|identical|matching|individual) )+/i, ''), true);
  if (!plural) return;
  const head = headNoun(plural), tail = plural.slice(head.length);
  const setIn = / (?:in|on|at) (.+)$/i.exec(tail)?.[1];
  if (setIn && isPlace(setIn)) return;
  // Features of a place come in twos, or sit somewhere in it.
  if (featureNoun.test(head) && !(placed && counted) || /\bdistant\b/i.test(head)) return;
  if (/\b(?:left|right|sides?|corners?|frame|reels?)\b| (?:above|across|along|at|behind|beneath|beyond|by|near|over|past|through|to|under) /i.test(tail)) return;
  if (!placed && / (?:in|on) (?:an?|the) (?!.*\b(?:plinth|pedestal|base|stand|column|pillar|block)s?\b)/i.test(tail)) return;
  const last = head.replace(/^.* /, '');
  if (/ (?:an?|the) /i.test(head) || head.split(' ').slice(0, -1).some(isPlural) || (!isPlural(last) && !counted)) return;
  const one = (name: string) => (/^(?:[aei]|o(?!ne\b)|u(?!ni|ku|s[ei]|t[ei])|hour|heir)/i.test(name) ? 'an ' : 'a ') + name.replace(/[^ ]+$/, singular);
  // Each member of the pair stands on one base of its own.
  return one(head) + tail.replace(/^( (?:that|which)) are\b/i, '$1 is')
    .replace(/^((?: (?:standing|sitting|resting|perched|mounted))? (?:on|atop|upon) )((?!(?:an?|the|its|their) )[\w -]+?)(?= with |$)/i,
      (whole, on: string, base: string) => isPlural(base.replace(/^.* /, '')) ? on + one(base) : whole);
}

// The verb of "a fox stands on a rock", with a word such as "guard" or "open" that only it explains.
const staysPut = new RegExp(`^(.+?) (?:(?:that|which|who) (stands?|sits?|rests?|lies?)|(${stays}))(?: (?!and |or )[\\w-]+)??(?=$|,| (?:${prepositions}|${carrying}|with) )`, 'i');
// Where an object stands in the picture says nothing about the object itself.
const exactly = '(?: (?:just|right|directly|partly|slightly))?';
const besideFrame = new RegExp(`${exactly} (?:in front of|${prepositions}) the (?:[\\w'’-]+ ){0,6}?`
  + `(?:${reelFrame}|scene|image|picture|screen|left|right|corner|side|edge)(?: (?:side|corner|edge|rails?))?(?=$|,| (?:and|with|${carrying}) )`, 'gi');
const elsewhere = /\b(?:behind|beyond|distan(?:t|ce)|far|horizon|background|backdrop|away|overhead)\b/i;
// A dancing bear can stand still. A bear dancing can't.
const moving = new RegExp(` (?:climbing|dancing|drifting|floating|flowing|flying|galloping|jumping|leaping|moving|rolling|running|sailing|soaring|spinning|swaying`
  + `|swimming|swinging|walking|wandering)(?=$|,|(?: (?:just|right|(?!(?:\\w*fly|family|lily)\\b)\\w+ly))? (?:and|across|along|around|down|past|through|toward|towards|up|with|${prepositions}|in front)\\b)`
  + `| (?:that|which|who) (?!(?:${stays}|stand|sit|rest|lie|is|are|has|have)\\b)`, 'i');
// How far away the object is, not something with it or behind it.
const faraway = new RegExp(`(?:^(?:there )?${posture}| (?:${stays}|(?:that|which|who) (?:stand|sit|rest|lie)))(?:(?! (?:and|with|while|before|against|in front of|${carrying}) ).)* (?:distan(?:t|ce)|far|horizon|background|backdrop)\\b`, 'i');
// "A pair of lamp" is no subject, so its "stands" are things.
const severalOf = /\b(?:pair|couple|trio|row|line|group|cluster|collection|series|set) of (?:.* )?([\w-]+)$/i;
const verbFirst = new RegExp(`^(?:there )?${posture} `, 'i');

/** The object of "a fox stands in front of the frame" or "stands a fox", without its verb and its place. */
function standingObject(sentence: string, named: string | undefined) {
  const text = sentence.replace(/[.!? ]+$/, '').replace(verbFirst, '');
  const read = named ? objectName(text) ?? named : text;
  const [whole = '', subject = '', which = '', verb = which] = staysPut.exec(read) ?? [];
  const [, several] = severalOf.exec(subject) ?? [];
  // "Two lamp stands" and "a brass stand" are objects, not sentences.
  const stands = several && !which && !isPlural(several) ? false
    : /s$/i.test(verb) ? /^(?:an?|one|the) /i.test(subject) : isPlural(several ?? headNoun(subject).replace(/^.* /, ''));
  const rest = stands ? read.slice(whole.length) : '';
  const object = stands ? subject + rest : read;
  // A roof belongs to the castle, so what follows it says where the castle is. A mountain peak doesn't.
  if (faraway.test(sentence.replace(/ with ([\w '’-]+?)(?= in the )/i, (detail, part: string) => isPart(part) && !placeWord.test(part) ? '' : detail))) return;
  if (named) return object;
  if (!(stands || verbFirst.test(sentence)) || elsewhere.test(text) || moving.test(text)) return;
  return objectName(object.replace(besideFrame, ''));
}

// Separate the object just before a position from the setting in front of it.
function placedObject(text: string, { opening, balanced, pair }: { opening: boolean; balanced: boolean; pair: boolean }) {
  const spoken = text.replace(/[, ]+$/, '');
  const finite = new RegExp(` ${posture}(?: (?:on|upon) the [\\w-]+)?$`, 'i').test(spoken)
    || new RegExp(` ${posture} (?:on|upon) (?:an?|one) [\\w -]+$`, 'i').test(spoken);
  const body = spoken.replace(new RegExp(` (?:${posture}|standing|sitting|resting|placed|positioned|set)(?: (?:on|upon) the [\\w-]+)?$`, 'i'), '')
    .replace(new RegExp(` ${posture}(?= (?:on|upon) (?:an?|one) [\\w -]+$)`, 'i'), '');
  const list = clauses(body);
  // The count starts a pair's description, commas included.
  const counted = pair ? list.findLastIndex(clause => count.test(clause.replace(/^(?:and |with )+/i, '').replace(command, ''))) : -1;
  let phrase = counted < 0 ? list.pop()! : list.splice(counted).join(', ');
  // "A clock, with a cracked face, on the left" keeps its detail.
  if (/^with /i.test(phrase) && isPart(phrase.slice(5)) && list.length) phrase = `${list.pop()!}, ${phrase}`;
  let before = list.join(', ');
  const take = (cut: number, skip: number) => {
    const left = phrase.slice(0, cut).trim();
    before = [before, left].filter(Boolean).join(', ');
    phrase = phrase.slice(cut + skip).trim();
  };
  const intro = phrase.lastIndexOf(': ');
  const introduced = intro >= 0 ? phrase.slice(0, intro + 1) : '';
  if (intro >= 0) phrase = phrase.slice(intro + 2);
  phrase = phrase.trim().replace(/^(?:and|with|featuring) /i, '').replace(command, '').replace(/^there (?:is|are) /i, '');
  const separate = new RegExp(` and (?=${pair ? newObject : `${article} `})`, 'i').exec(phrase);
  if (separate && !link.test(phrase.slice(0, separate.index))) take(separate.index, separate[0].length);
  const linked = / flanked by /i.exec(phrase) ?? link.exec(phrase);
  if (linked) {
    const context = phrase.slice(0, linked.index), detail = phrase.slice(linked.index + linked[0].length);
    if (/flanked/i.test(linked[0]) || setsPlace(context) || (framePhrase(context) && !finishDetail(detail))
      || (opening && !finite && !isPart(detail) && (balanced || (pair && count.test(detail)) || !/^(?:an?|one|the) /i.test(context)))) {
      take(linked.index, linked[0].length);
    } else if (!/^ (?:with|featuring) $/i.test(linked[0]) || !(finite || isPart(detail))) return;
  }
  // Prefer the join before a new object to one between two adjectives.
  const join = [...phrase.matchAll(new RegExp(` and (?=${newObject})`, 'gi'))].at(-1)?.index ?? phrase.toLowerCase().lastIndexOf(' and ');
  if (join >= 0) {
    const first = phrase.slice(0, join), second = phrase.slice(join + 5);
    const detailed = link.test(first), afterFrame = framePhrase(first);
    const several = !pair && !detailed && /^(?:two|twin) /i.test(second) && !afterFrame && !isPlace(first);
    if (!several && new RegExp(`^${newObject}`, 'i').test(second) && !(detailed && isPart(second))) {
      if (detailed && !finite && !afterFrame) return;
      if (!detailed || afterFrame) {
        before = before ? `${before}${linked ? ' with' : ','} ${first}` : first;
        phrase = second;
      }
    } else if (!several && !detailed && !describes.test(first)) {
      if (afterFrame || isPlace(first)) {
        before = before ? `${before} with ${first}` : first;
        phrase = second;
      } else if (!isPart(second) && (pair || / /.test(second) || isPlural(second) || !/^(?:an?|one|the) /i.test(first))) return;
    }
  }
  const name = pair ? pairMember(phrase, true) : objectName(phrase);
  if (!name) return;
  const kept = [introduced && !layoutDetail(introduced) && !command.test(introduced) ? introduced : '', before].filter(Boolean).join(' ')
    .replace(/(?:[,:]| (?:and|with|featuring))+$/i, '');
  return { name, kept: /^(?:and|with)?$/i.test(kept) ? '' : kept };
}

// Fill the props that the note places, and return the words it leaves.
function takePositions(text: string, opening: boolean, props: Props) {
  let rest = '', start = 0;
  const matches = [...text.matchAll(position)];
  for (const [i, match] of matches.entries()) {
    let end = match.index + match[0].length;
    const before = text.slice(start, match.index);
    const side = match[1]?.toLowerCase();
    const place = side === 'left' || side === 'right' ? side
      : /^,? (?:beside|near|next)/i.test(match[0]) ? 'beside' : 'pair';
    const first = match[1] && (props.left ?? props.right);
    const found = first && /^(?:and )?(?:another|(?:an)?other one|a second(?: one)?)$/i.test(before.trim())
      ? { name: first, kept: '' } : placedObject(before, { opening: opening && !start, balanced: !!match[1] && !!matches[i + 1]?.[1], pair: place === 'pair' });
    // A place holds one object. A second one stays where the artist wrote it.
    if (!found || props[place] || (!match[1] && full(props))) rest += text.slice(start, end);
    else {
      rest += (rest && found.kept && ', ') + found.kept;
      // Words after a position can still describe its object.
      const [detail = ''] = /^,? (?:with|holding|wearing) [^,.!?]+?(?= and (?:an?|one|the) |[,.!?]|$)/i.exec(text.slice(end)) ?? [];
      if (match[1] && detail && detail.search(position) < 0 && !placeWord.test(detail) && !lighting.test(detail) && !frameNoun.test(detail)
        && !layoutDetail(detail.replace(/^,? \w+ /, ''))) {
        found.name += detail;
        end += detail.length;
      }
      props[place] = found.name;
    }
    start = end;
  }
  return rest + text.slice(start);
}

function takeLeads(note: string, props: Props, sentences: boolean) {
  const leads = [...note.matchAll(sideLead)];
  // "A fox, on the left, and a lamp, on the right" names each object first.
  if (leads[0]?.index && note.slice(leads[0].index + leads[0][0].length, leads[1]?.index).search(position) >= 0) return note;
  let rest = note.slice(0, leads[0]?.index);
  for (const [i, lead] of leads.entries()) {
    const text = note.slice(lead.index + lead[0].length, leads[i + 1]?.index);
    const [first = '', ...others] = clauses(text);
    // Details such as ", with a faceted stopper" still describe the object.
    while (/^(?:with|featuring|its|holding|wearing) /i.test(others[0] ?? '')) others[0] = `, ${others[0]}`;
    const details = others.findIndex(clause => !clause.startsWith(', '));
    const own = others.slice(0, details < 0 ? undefined : details).join('');
    let object = first + own, remainder = others.slice(details < 0 ? others.length : details).join(', ');
    const next = object.search(position), join = next < 0 ? -1 : object.slice(0, next).toLowerCase().lastIndexOf(' and ');
    if (join >= 0) {
      remainder = object.slice(join + 5) + (remainder && `, ${remainder}`);
      object = object.slice(0, join);
    }
    const named = objectName(object.replace(new RegExp(`^${posture} `, 'i'), ''));
    const name = sentences ? standingObject(object, named) : named;
    const place = (lead[1] ?? lead[2])!.toLowerCase() === 'left' ? 'left' : 'right';
    if (!name || props[place]) rest += note.slice(lead.index, leads[i + 1]?.index);
    else {
      props[place] = name;
      if (remainder) rest += (rest && ', ') + remainder;
    }
  }
  return rest;
}

// "Flanked by twin tigers" places a pair. A mixed list stays in the setting.
function takeFlanks(note: string, props: Props) {
  const match = /,? flanked by ([^,.!?]+)/i.exec(note);
  if (!match || full(props)) return note;
  const [text, list = ''] = match, after = note.slice(match.index + text.length);
  if (list.search(position) >= 0 || after.search(position) === 0 || / and /i.test(list) || /^(?:an?|one|the) /i.test(list)) return note;
  props.pair = pairMember(list, true);
  return props.pair ? note.slice(0, match.index) + after : note;
}

function finishDetail(text: string) {
  const detail = text.replace(/^(?:and )?(?:with )?/i, '');
  const head = detail.split(/ (?:of|from|with|featuring) /i, 1)[0]!;
  return !layoutDetail(detail) && !lighting.test(detail) && !relation.test(head.replace(pairedMaterials, '$1 ')) && (frameMaterial.test(head) || frameOrnament.test(head));
}

function framePhrase(clause: string) {
  const found = frameNoun.exec(clause);
  if (!found) return;
  const before = clause.slice(0, found.index);
  const after = clause.slice(found.index + found[0].length);
  const boundary = [...before.matchAll(/ (?:with|featuring|behind) /gi)].at(-1);
  const start = boundary ? boundary.index + boundary[0].length : /^(?:(?:and|with|featuring) )*/i.exec(before)![0].length;
  const described = before.slice(start);
  // A noun phrase may follow the setting. Reject descriptive verbs, compounds
  // and references where a different object is positioned beside the frame.
  if (described.split(' ').length > 9 || relation.test(described.replace(pairedMaterials, '$1 ')) || / of /i.test(described)
    || builtFrame.test(described) || /^ (?:an?|the)\b/i.test(after)) return;
  const reel = found[0].toLowerCase() !== 'frame';
  if (!reel && !/^(?: ?:| (?:is|made of) )/.test(after) && !(/^[.!?]?$/.test(after) && described && !/\bthe\b/i.test(described)) && !/^(?:an?|the) /i.test(described) && !frameStyle.test(described) && !frameMaterial.test(described.trimEnd())) return;
  // "A frame of palm trees" is a view, not a reel frame.
  if (!reel && /^ of /i.test(after) && !frameStyle.test(described) && !finishDetail(after.slice(4).split(/ and /i, 1)[0]!)) return;
  const scene = / (?:in|inside|within|against|around|before|amid|at) (?=(?:an?|the) )/i.exec(after);
  const place = scene ? after.slice(scene.index + scene[0].length) : '';
  // "In a floral design" describes the frame.
  if (scene && setsPlace(place) && !/\b(?:concept|design|theme)$/i.test(headNoun(place))) {
    return { finish: clause.slice(start, found.index + found[0].length + scene.index),
      setting: [clause.slice(0, boundary?.index ?? 0), place].filter(Boolean).join(' in ') };
  }
  const detailed = / (?:with|has|have) /i.test(after);
  let end = 0;
  const companion = after.split(/ and /i).findIndex((part, i) => {
    const own = i === 0 || finishDetail(part) || (detailed && !new RegExp(`^(?:${article}|two|twin) `, 'i').test(part) && !placeWord.test(part) && !lighting.test(part));
    if (own) end += part.length + (i ? 5 : 0);
    return !own;
  });
  return { setting: clause.slice(0, boundary?.index ?? 0), finish: clause.slice(start, found.index + found[0].length + end),
    companion: companion < 0 ? undefined : after.slice(end + 5) };
}

// "Two lamps with glass domes and drifting mist" lists more than the lamps.
function ownDetails(text: string) {
  const join = text.toLowerCase().lastIndexOf(' and ');
  const own = join < 0 || describes.test(text.slice(0, join)) || (link.test(text.slice(0, join)) && isPart(text.slice(join + 5)));
  return own ? [text, ''] as const : [text.slice(0, join), text.slice(join)] as const;
}

function readNote(note: string, props: Props) {
  const setting: string[] = [];
  const finish: string[] = [];
  let afterFrame = false;
  // "With two statues" names both props even when it gives no position.
  const takePair = (text: string) => {
    const [own, rest] = ownDetails(text);
    const name = full(props) || !count.test(own) ? undefined : pairMember(own, false);
    props.pair ??= name;
    return name && rest;
  };
  const directed = placementCommand.test(note);
  for (const clause of clauses(note.replace(command, ''))) {
    const phrase = framePhrase(clause);
    if (phrase) {
      const { companion } = phrase;
      const rest = takePair(companion ?? '')?.slice(5) ?? companion;
      if (!directed) setting.push([phrase.setting, rest].filter(Boolean).join(' with '));
      finish.push(phrase.finish);
      afterFrame = !companion;
    } else if (afterFrame && finishDetail(clause)) {
      finish.push(clause);
    } else if (!directed) {
      const counted = countedPair.exec(clause);
      const rest = counted ? takePair(counted[1]!) : undefined;
      setting.push(counted && rest !== undefined ? clause.slice(0, counted.index) + rest : clause);
      afterFrame = false;
    }
  }
  return { setting: setting.map(scenery).filter(part => /[\p{L}\p{N}]/u.test(part)).join(', '), finish: finish.join(', ') };
}

// Drop what describes the game rather than the place.
function scenery(clause: string) {
  const [first = '', ...details] = clause.split(/(?= (?:with|featuring) )/i).filter(part => !spacing.test(part))
    .map(part => part.replace(underSubjects, '').replace(aroundFrame, ''));
  const theme = first.replace(/\b\d+-reels? /gi, '').replace(/ reels? (?=(?:in|at|under|amid)\b)/gi, ' style ');
  const lead = theme === first ? first : theme.replace(/ slot\b/i, '');
  if (layoutDetail(lead)) return '';
  const kept = details.map(detail => {
    const [, joiner = '', text = ''] = /^( \w+ )(.*)$/s.exec(detail) ?? [];
    if (!layoutDetail(text)) return detail;
    const rest = text.split(/ and /i).filter(part => !layoutDetail(part)).join(' and ');
    return rest && joiner + rest;
  });
  return (lead + kept.join('')).trim().replace(size, '').replace(/ slot(?: (?:game|scene|backdrop))?(?=[.!?]?$)/i, '').replace(/ {2,}/g, ' ').trim();
}

// A sentence can open with "Without a cloud in the sky" and still set the scene.
function setsScene(note: string) {
  const parts = note.replace(/[.!?]+$/, '').split(/,? but |, /i).slice(1);
  return parts.slice(parts.findLastIndex(part => avoided.test(part)) + 1).some(part => !layoutDetail(part));
}

/** `sentences` is off only for a build that began before objects were read from full sentences. */
export function readDirection(direction: string, sentences = true) {
  const setting: string[] = [];
  const finish: string[] = [];
  const props: Props = { left: undefined, right: undefined, pair: undefined, beside: undefined };
  // Single spaces keep every later pattern simple and fast.
  const text = direction.split(/[;\r\n]/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('; ');
  const notes = text.split(/(?:(?<=[.!?。]) |; )(?!one (?:on|at|to) )/i).filter(Boolean);
  for (const [index, raw] of notes.entries()) {
    if (exclusion.test(raw)) {
      if (setsScene(raw)) setting.push(raw);
      continue;
    }
    const note = raw.replace(stageCommand, '');
    const rest = takePositions(takeLeads(takeFlanks(note, props), props, sentences), index === 0, props);
    const layer = readNote(rest === note ? note : rest.replace(/^(?:[, ]|and )+/i, ''), props);
    if (layer.setting) setting.push(layer.setting);
    if (layer.finish) finish.push(layer.finish.replace(size, '').replace(/ {2,}/g, ' ').trim());
  }
  // "Beside the frame" names a place but no side, so it fills a free one.
  const { pair, beside } = props;
  const left = props.left ?? beside ?? pair, right = props.right ?? (left === beside ? undefined : beside) ?? pair;
  // Two placed objects leave no room for another.
  setting.push(...[beside, pair].filter((name): name is string => name !== undefined && name !== left && name !== right));
  return {
    setting: setting.map((part, i) => i < setting.length - 1 && !/[.!?。]$/.test(part) ? part + '.' : part).join(' '),
    finish: finish.join(' '), left, right, pair,
  };
}

// A name without words, such as "...", says no more than the default name.
function layerName(name: string, fallback: string) {
  return /[\p{L}\p{N}]/u.test(name) ? name.trim() : fallback;
}

function borrowsContext(label: string) {
  return label.split(/\s+/).length <= 4 && !/[,;\r\n]|[.!?]\s+/.test(label);
}

export function sceneryDirection(name: string, artDirection: string) {
  const label = layerName(name, 'Background');
  // Only short labels borrow the concept's setting. Descriptive names stand alone.
  const setting = borrowsContext(label) ? readDirection(artDirection).setting : '';
  return 'Paint an empty, unobstructed scenic environment edge to edge, with continuous ground and open foreground. '
    + 'Omit foreground subjects, frames, reels, slot symbols, signage and text.'
    + (/^(background|scenery)$/i.test(label) ? '' : `\nApproved background: ${label}.`)
    + (setting ? `\nSetting, palette, lighting and style reference (use only details compatible with this layer): ${setting}` : '');
}

export function frameDirection(name: string, region: Region, opening: ApprovedBreakdown['grid']['opening'], artDirection: string) {
  const label = layerName(name, 'Reel frame');
  const named = !/^(reel )?frame$/i.test(label);
  const { x, y, width, height } = opening;
  const left = x - region.x, top = y - region.y;
  const right = region.width - left - width, bottom = region.height - top - height;
  const finish = named ? '' : readDirection(artDirection).finish;
  return 'Paint one isolated, straight-on rectangular reel frame with four complete rails and all outer edges in view. '
    + `Its single empty central opening has a ${width}:${height} width-to-height ratio. `
    + `In a ${region.width} by ${region.height} crop, place the opening ${left} pixels from the left and ${top} from the top. `
    + `Fit the rail thicknesses to the approved margins of ${top} top, ${right} right, ${bottom} bottom and ${left} left pixels. `
    + 'Align all four inner rails to the opening edges. '
    + 'Use a plain solid neutral backdrop, also visible through the opening. '
    + 'Omit scenery, props, reels, symbols and text.'
    + (named ? `\nApproved frame: ${label}.` : '')
    + (finish ? `\nFrame material and ornament reference: ${finish}` : '');
}

export function propDirection({ name, region }: Pick<Subject, 'name' | 'region'>, artDirection: string, primary: boolean) {
  const label = layerName(name, 'Prop').replace(/[.!?]+$/, '');
  const generic = genericProp.exec(label);
  const direction = readDirection(artDirection);
  const side = generic?.[1]?.toLowerCase();
  const identity = generic ? side === 'left' || side === 'right' ? direction[side] : direction.pair : label;
  const style = artStyle.exec(artDirection.replace(/\s+/g, ' '))?.[0];
  // A name that states its own style overrides the concept's.
  const medium = !generic && artStyle.test(label) ? 'Game asset illustration'
    : (style ? style.charAt(0).toUpperCase() + style.slice(1) + (/styled?$/i.test(style) ? '' : ' style') : 'Stylized painted')
      + ' game asset illustration';
  // An image model cannot choose a subject. Name a concrete object for it.
  const keepsake = primary ? 'one freestanding ornamental object' : 'one decorated vessel with a lid and a wide foot';
  return `${medium} of ${identity ?? keepsake}. `
    + 'One single object, shown whole from its top to its base, centered with clear empty space on every side, '
    + `its ${region.width > region.height ? 'width' : 'height'} filling three quarters of the image, `
    + 'isolated on a plain flat light gray studio backdrop.'
    + (!identity && direction.setting ? ` It is a keepsake that symbolizes this theme: ${direction.setting}` : '');
}

// What hangs over a frame, stands before it or does something to it. A part such as "bound with rope" or "with carved leaves" is the frame's own.
const covering = new RegExp('\\b(?:cover|overgrow|drap|hang|hung|hid|obscur|cloak|cling|climb|creep|trail|twin|wrap|spill|dangl|droop|lean|perch|sit|stand|rest|lie|lying|grow|peek|buried|dusted)'
  + '|\\b(?:in front|over|across|atop|on top|behind|beneath|under|before|between)\\b', 'i');
const loose = /\b(?:leaves|foliage|ivy|vines?|moss|snow|icicles?|branch(?:es)?|flowers?|blossoms?|seaweed|cobwebs?)\b/i;
const shaped = /\b(?:carved|engraved|etched|sculpted|embossed|painted|inlaid|cast)\b/i;
// "Blocked by a bear" says what something does to the frame. Only "carved by hand" and the like say how it was made.
const doneTo = / (?!(?:made|built|crafted|forged|wrought|woven|hewn|bound|carved|engraved|etched|sculpted|embossed|painted|inlaid|cast) )[^ ]+ by /i;

/** What the concept's text calls the frame, without what isn't a part of it. Nothing when even its name says that something covers it. */
function bareFrame(finish: string) {
  const foreign = (part: string) => covering.test(part) || doneTo.test(part) || (loose.test(part) && !shaped.test(part))
    || (new RegExp(`^ (?:with|and|featuring) ${newObject}`, 'i').test(part) && !finishDetail(part.trim()));
  const [, name = '', details = ''] = /^(.*?\bframe\b)(.*)$/i.exec(namedFrame(finish)) ?? [];
  if (foreign(name)) return '';
  const parts = details.split(/(?= (?:with|and|featuring) )/i), end = parts.findIndex(foreign);
  return name + parts.slice(0, end < 0 ? parts.length : end).join('');
}

/**
 * The words for one hidden area of a split's layer. A model paints whatever it reads, so they name only what
 * belongs there. Without a layer of its own, the frame is a part of the Background.
 */
export function fillDirection(layer: FillLayer, framed: boolean, artDirection: string) {
  const { setting, finish } = readDirection(artDirection);
  if (layer === 'frame') return completionWords(bareFrame(finish));
  if (layer === 'panel') {
    const style = artStyle.exec(artDirection.replace(/\s+/g, ' '))?.[0], painted = style ? ` ${style.charAt(0).toUpperCase() + style.slice(1)}.` : '';
    return `One plain, continuous panel surface, evenly lit. Its material, color, light and fine texture run on through the whole area.${painted}`;
  }
  return framed ? fillWords(sceneryDirection('Background', artDirection))
    : `The scenery and ${namedFrame(finish)} in it run on through the whole area, with the same surfaces, light and fine texture as around it.${setting ? `\nSetting: ${setting}` : ''}`;
}
