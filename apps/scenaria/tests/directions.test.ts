import assert from 'node:assert/strict';
import test from 'node:test';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { fillDirection, propDirection, readDirection, sceneryDirection } from '../worker/directions.ts';

type Layers = { setting?: string; finish?: string; left?: string; right?: string };
const both = (prop: string) => ({ left: prop, right: prop });
// Omitted fields must be empty. A prop or finish leaves the setting only when
// the words clearly name an object and its place; other words stay as written.
const corpus: [group: string, cases: [direction: string, expected: Layers][]][] = [
  ['pairs placed one by one', [
    ['A bamboo garden with two stone lanterns, one on the left side and the other on the right side.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden with two stone lanterns, one on the left of the frame and one on the right of the frame.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden with a pair of stone lanterns: one to the left and another to the right of the reels.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden. Add two stone lanterns. One on the left of the reels, one to the right.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden. There are two stone lanterns, one on the left and one on the right.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden with a stone lantern on the left and another on the right.',
      { setting: 'A bamboo garden', ...both('a stone lantern') }],
    ['A bamboo garden with a stone lantern on the left and right.', { setting: 'A bamboo garden', ...both('a stone lantern') }],
  ]],
  ['a place with placed objects in any sentence', [
    ['Ukiyo-e style. A misty koi garden with a stone lantern on the left and a bonsai on the right.',
      { setting: 'Ukiyo-e style. A misty koi garden', left: 'a stone lantern', right: 'a bonsai' }],
    ['Temple of the Sun. A sandstone courtyard with a bronze sphinx on the left and a golden falcon on the right.',
      { setting: 'Temple of the Sun. A sandstone courtyard', left: 'a bronze sphinx', right: 'a golden falcon' }],
    ['Temple of the Sun: a sandstone courtyard with a bronze sphinx on the left and a golden falcon on the right, drifting dust.',
      { setting: 'Temple of the Sun: a sandstone courtyard, drifting dust', left: 'a bronze sphinx', right: 'a golden falcon' }],
    ['A sandstone courtyard has a bronze sphinx on the left. There is a golden falcon on the right.',
      { setting: 'A sandstone courtyard', left: 'a bronze sphinx', right: 'a golden falcon' }],
    ['Atlantis with a coral trident on the left and a pearl shell on the right.',
      { setting: 'Atlantis', left: 'a coral trident', right: 'a pearl shell' }],
    ['A tropical beach with a red apple with a short stem on the left and a green palm leaf with dew drops on the right.',
      { setting: 'A tropical beach', left: 'a red apple with a short stem', right: 'a green palm leaf with dew drops' }],
    ['A misty koi garden with a brass lantern with a glowing glass dome on the left and a bonsai with twisted roots on the right.',
      { setting: 'A misty koi garden', left: 'a brass lantern with a glowing glass dome', right: 'a bonsai with twisted roots' }],
    ['A steampunk workshop. A brass clock showing 12:00 on the left and an oil lamp on the right.',
      { setting: 'A steampunk workshop', left: 'a brass clock showing 12:00', right: 'an oil lamp' }],
    ['A misty koi garden and a tall, weathered stone lantern on the left.',
      { setting: 'A misty koi garden', left: 'a tall, weathered stone lantern' }],
    ['A misty koi garden and a gold and ivory box on the left.', { setting: 'A misty koi garden', left: 'a gold and ivory box' }],
    ['A misty koi garden with a clock showing 12:00 on the left side of the frame through falling snow.',
      { setting: 'A misty koi garden with a clock showing 12:00 on the left side through falling snow' }],
    ['A misty koi garden with two brass bells to the left of a well.', { setting: 'A misty koi garden with two brass bells to the left of a well' }],
    ['A misty koi garden, a stone lantern, on the left, and a bonsai, on the right.',
      { setting: 'A misty koi garden', left: 'a stone lantern', right: 'a bonsai' }],
    ['A misty koi garden. On the left, a stone lantern, drifting mist, soft dawn light. On the right, a bonsai.',
      { setting: 'A misty koi garden. drifting mist, soft dawn light', left: 'a stone lantern', right: 'a bonsai' }],
    ['A misty koi garden. On the left, a stone lantern, and a bonsai on the right.',
      { setting: 'A misty koi garden', left: 'a stone lantern', right: 'a bonsai' }],
    ['A misty koi garden. Left: a stone lantern; Right: a bonsai', { setting: 'A misty koi garden', left: 'a stone lantern', right: 'a bonsai' }],
    ['A quiet library. A brass clock with a cracked face on the left.', { setting: 'A quiet library', left: 'a brass clock with a cracked face' }],
    ['A quiet library. The pharaoh\'s compass sits on a low marble table on the left.',
      { setting: 'A quiet library', left: 'the pharaoh\'s compass on a low marble table' }],
    ['A quiet library\n\nwith  a   brass\tclock on the left', { setting: 'A quiet library', left: 'a brass clock' }],
    ['A samurai dojo with a suit of armor on the left and a katana stand on the right.',
      { setting: 'A samurai dojo', left: 'a suit of armor', right: 'a katana stand' }],
    ['A bakery with a tall cake on the left with pink frosting and a rolling pin on the right.',
      { setting: 'A bakery', left: 'a tall cake with pink frosting', right: 'a rolling pin' }],
    ['A bakery with a chef on the left, with a big hat, and a tall cake on the right.',
      { setting: 'A bakery', left: 'a chef, with a big hat', right: 'a tall cake' }],
    ['A mystical library. A wizard stands on the left holding a staff.', { setting: 'A mystical library', left: 'a wizard holding a staff' }],
    ['A garden, with the left prop being a gnome and the right prop a birdhouse.', { setting: 'A garden', left: 'a gnome', right: 'a birdhouse' }],
    ['A cave. The left side has a glowing crystal and the right side has a mine cart.',
      { setting: 'A cave', left: 'a glowing crystal', right: 'a mine cart' }],
    ['A tea room. In the lower left corner, a porcelain teapot. To the right of the frame is a cherry blossom branch.',
      { setting: 'A tea room', left: 'a porcelain teapot', right: 'a cherry blossom branch' }],
    ['A cozy kitchen with a mortar and pestle on the left and a red and white teapot on the right.',
      { setting: 'A cozy kitchen', left: 'a mortar and pestle', right: 'a red and white teapot' }],
    ['A sunny vineyard with an oak barrel on the left and a stone well and a wine bottle on the right.',
      { setting: 'A sunny vineyard, a stone well', left: 'an oak barrel', right: 'a wine bottle' }],
    ['A summer beach slot game with a red apple on the left and palm leaves on the right',
      { setting: 'A summer beach', left: 'a red apple', right: 'palm leaves' }],
    ['A snowy forest. Left prop: a fox. The right prop is an owl.', { setting: 'A snowy forest', left: 'a fox', right: 'an owl' }],
    ['A knight with a sword on the left and a dragon on the right.', { left: 'a knight with a sword', right: 'a dragon' }],
    ['A bronze fox beside the reel frame. A misty koi garden with a stone lantern on the left.',
      { setting: 'A misty koi garden', left: 'a stone lantern', right: 'a bronze fox' }],
    ['A library with two brass owls, two clay jars.', { setting: 'A library, two clay jars', ...both('a brass owl') }],
    ['A library with a brass owl on the left and a globe on the right. Two clay jars on each side.',
      { setting: 'A library. Two clay jars on each side', left: 'a brass owl', right: 'a globe' }],
    ['A misty koi garden with a stone lantern on the left. A clay jar on the left.',
      { setting: 'A misty koi garden. A clay jar on the left', left: 'a stone lantern' }],
    ['A MISTY KOI GARDEN WITH A STONE LANTERN ON THE LEFT AND A BONSAI ON THE RIGHT.',
      { setting: 'A MISTY KOI GARDEN', left: 'A STONE LANTERN', right: 'A BONSAI' }],
  ]],
  ['objects and scenery that flank the place', [
    ['A temple courtyard flanked by a bronze sphinx on the left and a golden falcon on the right.',
      { setting: 'A temple courtyard', left: 'a bronze sphinx', right: 'a golden falcon' }],
    ['A temple courtyard flanked by a bronze sphinx on the left, and a golden falcon on the right.',
      { setting: 'A temple courtyard', left: 'a bronze sphinx', right: 'a golden falcon' }],
    ['A temple courtyard flanked by twin bronze sphinxes, drifting dust.', { setting: 'A temple courtyard, drifting dust', ...both('a bronze sphinx') }],
    ['An old pier flanked by two stone lanterns, one on each side.', { setting: 'An old pier', ...both('a stone lantern') }],
    ['An old pier flanked by two stone lanterns under a full moon.', { setting: 'An old pier flanked by two stone lanterns under a full moon' }],
    ['Temple of the Sun and a pair of oil lamps with glass domes on each side.',
      { setting: 'Temple of the Sun', ...both('an oil lamp with glass domes') }],
    ['A temple courtyard flanked by a bronze sphinx and a golden falcon.', { setting: 'A temple courtyard flanked by a bronze sphinx and a golden falcon' }],
    ['A quiet alpine lake flanked by tall pine trees and snowy cliffs.', { setting: 'A quiet alpine lake flanked by tall pine trees and snowy cliffs' }],
    ['A quiet alpine lake flanked by tall pine trees.', { setting: 'A quiet alpine lake flanked by tall pine trees' }],
    ['A quiet alpine lake with snowy cliffs on each side.', { setting: 'A quiet alpine lake with snowy cliffs on each side' }],
  ]],
  ['objects in full sentences', [
    ['A misty forest. A carved oak frame. On the left, a red fox stands in front of the frame. On the right, a brass bell rests beside the frame.',
      { setting: 'A misty forest', finish: 'A carved oak frame', left: 'a red fox', right: 'a brass bell' }],
    ['A misty forest. On the left, a wooden wheel stands in front of the lower left corner of the frame. On the right, a stack of old crates sits near the right edge.',
      { setting: 'A misty forest', left: 'a wooden wheel', right: 'a stack of old crates' }],
    ['A misty forest. On the left stands a red fox in front of the frame. On the right there sits a barn owl.',
      { setting: 'A misty forest', left: 'a red fox', right: 'a barn owl' }],
    ['A misty forest. On the left, a red fox stands on a mossy rock. On the right, two barrels stand beside the frame.',
      { setting: 'A misty forest', left: 'a red fox on a mossy rock', right: 'two barrels' }],
    ['A misty forest. On the left, a tall, weathered lantern stands in front of the frame, with a red scarf. On the right, a chest sits open.',
      { setting: 'A misty forest', left: 'a tall, weathered lantern, with a red scarf', right: 'a chest' }],
    ['A misty forest. On the left, a red fox stands in front of the frame and a lamp stands on the right.',
      { setting: 'A misty forest', left: 'a red fox', right: 'a lamp' }],
    ['A misty forest. On the left, a guard dog lies asleep in front of the frame. On the right, a knight stands guard holding a torch.',
      { setting: 'A misty forest', left: 'a guard dog', right: 'a knight holding a torch' }],
    ['A misty forest. On the left, two lions that stand in front of the frame. On the right, there are two owls that sit in front of the frame.',
      { setting: 'A misty forest', left: 'two lions', right: 'two owls' }],
    ['A misty forest. On the left, a pair of foxes stand in front of the frame. On the right, a dancing bear stands in front of the frame.',
      { setting: 'A misty forest', left: 'a pair of foxes', right: 'a dancing bear' }],
    // Without a verb of standing, these are objects.
    ['A misty forest. On the left, a brass lamp stand. On the right, two hat stands.', { setting: 'A misty forest', left: 'a brass lamp stand', right: 'two hat stands' }],
    ['A misty forest. On the left, a row of music stands. On the right, a pair of lamp stands.', { setting: 'A misty forest', left: 'a row of music stands', right: 'a pair of lamp stands' }],
  ]],
  ['full sentences about scenery or something that moves', [
    'A misty forest. On the left, mist lies over the pond.',
    'A misty forest. On the left, an old tower stands far behind the left edge.',
    'A misty forest. On the right, a boat lies drifting near the right edge.',
    'A misty forest. On the left, a dragon sits while smoke drifts.',
    'A misty forest. On the left, a castle stands in the distance.',
    'A misty forest. On the left stands a castle in the distance.',
    'A misty forest. On the left, a castle stands far away.',
  ].map((direction): [string, Layers] => [direction, { setting: direction }]).concat([
    ['A misty forest. On the left, there is a bird flying in front of the frame.', { setting: 'A misty forest. On the left, there is a bird flying in front.' }],
    ['A misty forest. On the left, there is a bird flying directly in front of the frame.', { setting: 'A misty forest. On the left, there is a bird flying directly in front.' }],
    ['A misty forest. On the left, a bird that flies in front of the frame.', { setting: 'A misty forest. On the left, a bird that flies in front.' }],
  ])],
  ['directions that belong to the scenery', [
    'A cobblestone path turning to the left through a sunlit alpine village.',
    'A cobblestone path turning to the left.',
    'A glowing river curving to the right past basalt cliffs.',
    'A quiet sandstone courtyard. Warm sunlight falls from upper left to lower right across the paving.',
    'A rainy courtyard. Soft blue lighting on the left.',
    'A sleepy village on the left bank of a wide river.',
    'A misty valley with a distant waterfall on the right.',
    'A courtyard where vines climb on the left of the temple.',
    'Mist drifts on the left.',
    'The sun sets on the left while the moon rises on the right.',
    'A robot with a balloon on the left.',
    'A circus tent with a lion on the left jumping through a hoop.',
    'A sphinx looking to the right.',
    'A garden with a fox and hounds on the left.',
  ].map(direction => [direction, { setting: direction }])],
  ['frame clauses', [
    ['A desert temple with a golden frame and a glowing golden sunset.',
      { setting: 'A desert temple with a glowing golden sunset', finish: 'a golden frame' }],
    ['A misty canyon with a carved bronze frame, warm sunlight on ancient stone, drifting clouds.',
      { setting: 'A misty canyon, warm sunlight on ancient stone, drifting clouds', finish: 'a carved bronze frame' }],
    ['An ornate gold frame in a sunlit Egyptian temple courtyard.',
      { setting: 'a sunlit Egyptian temple courtyard', finish: 'An ornate gold frame' }],
    ['A sunlit conservatory with a rusty iron window frame and climbing ivy.',
      { setting: 'A sunlit conservatory with a rusty iron window frame and climbing ivy' }],
    ['An ancient temple with a carved stone door frame leading into shadows.',
      { setting: 'An ancient temple with a carved stone door frame leading into shadows' }],
    ['A quiet harbor. An ornate gold frame. Show both props with clear separation from the frame.',
      { setting: 'A quiet harbor', finish: 'An ornate gold frame' }],
    ['A lagoon in a frame of palm trees.', { setting: 'A lagoon in a frame of palm trees' }],
    ['A timber A-frame cabin in deep snow.', { setting: 'A timber A-frame cabin in deep snow' }],
    ['A misty koi garden with a bronze reel frame and a jug of silver.',
      { setting: 'A misty koi garden with a jug of silver', finish: 'a bronze reel frame' }],
    ['A misty koi garden, a wide, ornate gold frame with ruby inlay, soft light.',
      { setting: 'A misty koi garden, soft light', finish: 'a wide, ornate gold frame with ruby inlay' }],
    ['A misty koi garden with a carved jade frame and a stone lantern on the left.',
      { setting: 'A misty koi garden', finish: 'a carved jade frame', left: 'a stone lantern' }],
    ['A temple with a scarab on the left, an ankh on the right, and a golden frame with hieroglyphs.',
      { setting: 'A temple', finish: 'a golden frame with hieroglyphs', left: 'a scarab', right: 'an ankh' }],
    ['An old tomb. Frame is golden with hieroglyphs. A jackal statue on the left.',
      { setting: 'An old tomb', finish: 'Frame is golden with hieroglyphs', left: 'a jackal statue' }],
    ['A snowy village: a snowman to the left, a decorated tree to the right, candy cane frame.',
      { setting: 'A snowy village', finish: 'candy cane frame', left: 'a snowman', right: 'a decorated tree' }],
    ['A frame made of bones around a graveyard with a skull on the left.',
      { setting: 'a graveyard', finish: 'A frame made of bones', left: 'a skull' }],
    ['A gold frame flanked by two dragons in a throne room.', { setting: 'a throne room', finish: 'A gold frame flanked by two dragons' }],
    ['A desert temple at golden sunset.', { setting: 'A desert temple at golden sunset' }],
  ]],
  ['one member of a pair', [
    ['A temple with two sphinxes in weathered bronze', { setting: 'A temple', ...both('a sphinx in weathered bronze') }],
    ['A temple with two sun-god statues', { setting: 'A temple', ...both('a sun-god statue') }],
    ['A beach with two palm-leaf fans', { setting: 'A beach', ...both('a palm-leaf fan') }],
    ['A temple with two bronze sphinxes on a sandstone plinth', { setting: 'A temple', ...both('a bronze sphinx on a sandstone plinth') }],
    ['A snowy forest with two silver wolves, one on each side.', { setting: 'A snowy forest', ...both('a silver wolf') }],
    ['A jungle with two giant palm leaves on each side.', { setting: 'A jungle', ...both('a giant palm leaf') }],
    ['A library with a brass atlas on each side.', { setting: 'A library', ...both('a brass atlas') }],
    ['A garden with two carved wooden lanterns standing on stone pedestals',
      { setting: 'A garden', ...both('a carved wooden lantern standing on a stone pedestal') }],
    ['A garden with two jade lanterns on stone pedestals with gold trim',
      { setting: 'A garden', ...both('a jade lantern on a stone pedestal with gold trim') }],
    ['A farm with two wooden barrels on dark grass, one on each side.', { setting: 'A farm', ...both('a wooden barrel on dark grass') }],
    ['A temple with carved gold and turquoise sphinxes on each side.', { setting: 'A temple', ...both('a carved gold and turquoise sphinx') }],
    ['A garden with tall, weathered stone lanterns on each side.', { setting: 'A garden', ...both('a tall, weathered stone lantern') }],
    ['A garden with two tall, weathered stone lanterns.', { setting: 'A garden', ...both('a tall, weathered stone lantern') }],
    ['A library with two brass hourglasses with glass domes and drifting dust.',
      { setting: 'A library and drifting dust', ...both('a brass hourglass with glass domes') }],
    ['A library and matching carved gold and turquoise owls on each side.',
      { setting: 'A library', ...both('a carved gold and turquoise owl') }],
    ['A garden with two stone lanterns flanking the reels under a full moon.', { setting: 'A garden with two stone lanterns under a full moon' }],
    ['A harbor with two brass knives, matching gloves', { setting: 'A harbor, matching gloves', ...both('a brass knife') }],
    ['A ruined cave filled with gold, two sleeping dragons, one on each side.',
      { setting: 'A ruined cave filled with gold', ...both('a sleeping dragon') }],
    ['An old temple. Two jaguar statues guard the reels.', { setting: 'An old temple', ...both('a jaguar statue') }],
    ['An old temple. Two jaguar statues guard the sides of the stairs.', { setting: 'An old temple. Two jaguar statues guard the sides of the stairs' }],
    ['An old temple with two jaguar statues greeting visitors.', { setting: 'An old temple with two jaguar statues greeting visitors' }],
    ['A sakura street with two paper umbrellas and falling petals.', { setting: 'A sakura street and falling petals', ...both('a paper umbrella') }],
    ['An old armory with a pair of crossed swords on each side.', { setting: 'An old armory', ...both('a crossed sword') }],
    ['A tomb with two gold sarcophagi.', { setting: 'A tomb', ...both('a gold sarcophagus') }],
    ['A desert plateau with two pale moons', { setting: 'A desert plateau with two pale moons' }],
    ['A harbor with two stone towers', { setting: 'A harbor with two stone towers' }],
    ['A garden with two koi in the pond', { setting: 'A garden with two koi in the pond' }],
  ]],
  ['scenery that shares layout or style words', [
    'A dark mossy cavern with a bright cave opening overlooking the sea.',
    'A warm western saloon with a long horizontal wooden bar and hanging lamps.',
    'A sunlit canyon. Without a single cloud in the sky, golden light warms the sandstone cliffs.',
    'A starship drifting through clear empty space.',
    'A temple where every statue glows.',
    'A courtyard with a marble fountain in the center.',
    'A quiet lake centered between snowy peaks.',
    'Ink-wash hills and a gold-framed horizon.',
    '静かな日本庭園、石灯籠と霧。',
    'Un jardín tranquilo con una fuente de piedra.',
    'Une plage ensoleillée au bord de la mer.',
  ].map(direction => [direction, { setting: direction }])],
  ['scenery after words about what to avoid', [
    'A sunlit canyon. Without a cloud in the sky, warm golden light.',
    'A sunlit palace hall. No clouds, warm marble arches.',
    'A cozy tavern. No smoke, no crowds, warm firelight.',
    'A cozy tavern. No smoke or crowds, candlelight.',
    'A cozy tavern. No crowds, but warm firelight.',
    'A rainy city. No crowds, a wet street with glowing neon signs.',
  ].map(direction => [direction, { setting: direction }])],
  ['a frame named before its place', [
    ['An ornate wooden frame in a snowy cottage.', { setting: 'a snowy cottage', finish: 'An ornate wooden frame' }],
    ['An ornate gold frame in a medieval castle.', { setting: 'a medieval castle', finish: 'An ornate gold frame' }],
    ['A carved wooden frame in an ancient shrine.', { setting: 'an ancient shrine', finish: 'A carved wooden frame' }],
    ...['design', 'theme', 'concept'].map(style => [`A quiet harbor. An ornate gold frame in a floral ${style}.`,
      { setting: 'A quiet harbor', finish: `An ornate gold frame in a floral ${style}` }] as [string, Layers]),
  ]],
  ['pairs whose plural ends in -men', [
    ['Two snowmen stand on each side.', both('a snowman')],
    ['Two guardsmen stand on each side.', both('a guardsman')],
    ['A snowy village. Two snowmen stand on each side.', { setting: 'A snowy village', ...both('a snowman') }],
    ['A frozen garden with two snowmen on each side.', { setting: 'A frozen garden', ...both('a snowman') }],
    ['A quiet library with a brass specimen stand on each side.', { setting: 'A quiet library', ...both('a brass specimen stand') }],
  ]],
  ['instructions that no layer should paint', [
    ...['No text, logos, buttons, numbers.', 'No text, stray animals, or people.', 'No text, company logos, UI buttons.', 'No people, cars and signs.',
      'No arch and no doorway.', 'No smoke, no crowds.', 'Without a cloud in the sky.'].map(avoid => [`A quiet harbor. ${avoid}`, { setting: 'A quiet harbor' }] as [string, Layers]),
    ['A quiet harbor. No text, logos or buttons. Without lettering or symbols.', { setting: 'A quiet harbor' }],
    ['A quiet harbor around the reels with a 5x3 grid and warm torchlight.', { setting: 'A quiet harbor with warm torchlight' }],
    ['A misty forest around the frame.', { setting: 'A misty forest' }],
    ['', {}], [' \n\t ', {}], ['...', {}],
  ]],
];

for (const [group, cases] of corpus) {
  void test(`concept text splits into layers: ${group}`, async t => {
    for (const [direction, expected] of cases) {
      await t.test(JSON.stringify(direction), () => {
        const { setting, finish, left, right } = readDirection(direction);
        const ending = (text: string) => text.replace(/[.!?。\s]+$/, '');
        assert.deepEqual({ setting: ending(setting), finish: ending(finish), left, right },
          { setting: ending(expected.setting ?? ''), finish: expected.finish ?? '', left: expected.left, right: expected.right });
      });
    }
  });
}

void test('a build from before full sentences were read gets the words it had', () => {
  const direction = 'A misty forest. On the left, a red fox stands on a rock. On the right, a brass bell stands in front of the frame.';
  const { setting, left, right } = readDirection(direction, false);
  assert.deepEqual({ setting, left, right }, { setting: 'A misty forest. On the right, a brass bell stands in front.', left: 'a red fox stands on a rock', right: undefined });
  assert.equal(readDirection(direction).right, 'a brass bell');
});

void test('a removal asks for the whole object of a sentence, and never for scenery or something that moves', () => {
  const asked = (direction: string) => removalWords(readDirection('A misty forest. ' + direction)).named.map(({ prompt }) => /^Remove (.+?), with anything/.exec(prompt)?.[1]);
  assert.deepEqual(asked('On the left, a row of music stands. On the right, a pair of lamp stands.'), ['the row of music stands on the left', 'the pair of lamp stands on the right']);
  assert.deepEqual(asked('On the left, two lions that stand in front of the frame. On the right, there are two owls that sit in front of the frame.'),
    ['the two lions on the left', 'the two owls on the right']);
  assert.deepEqual(asked('On the left, there is a lamp with a mountain in the background. On the right, a chest stands in front of a distant hill.'),
    ['the lamp with a mountain in the background on the left', 'the chest in front of a distant hill on the right']);
  assert.deepEqual(asked('On the left, a castle stands on a hill in the distance. On the right, there is a bird flying directly in front of the frame.'), []);
  assert.deepEqual(asked('On the left, there is a castle with a red roof in the distance. On the right, there is a bird flying swiftly in front of the frame.'), []);
  assert.deepEqual(asked('On the left, there is a lamp with a mountain peak in the background.'), ['the lamp with a mountain peak in the background on the left']);
  assert.deepEqual(asked('On the left, there is a dancing family in front of the frame.'), ['the dancing family on the left']);
  assert.deepEqual(asked('On the left, a castle stands in the distance. On the right, there is a bird flying in front of the frame.'), []);
});

void test('a fill of the Frame asks for the frame alone, and the split’s own words keep all of it', () => {
  const words = (frame: string) => /^Complete (.*?)\. Its missing part/.exec(fillDirection('frame', true, `Quiet harbor at night. ${frame}.`))![1];
  const plain = 'the large frame';
  for (const [text, wanted] of [
    ['A gold frame with leaves covering the lower left corner', 'the gold frame'],
    ['A carved oak frame with copper corners and ivy hanging over its left side', 'the carved oak frame with copper corners'],
    ['A gold frame draped in snow', 'the gold frame'], ['A gold frame with a bear standing in front of it', 'the gold frame'],
    ...['partly blocked by a polar bear', 'concealed by a barrel', 'overlapped by a coil of rope', 'half swallowed by sand', 'guarded by a stone lion']
      .map(what => [`A gold frame ${what}`, 'the gold frame'] as const),
    ['A gold frame with copper corners and a rail eclipsed by a bear', 'the gold frame with copper corners'],
    ['An oak frame carved by hand', 'the oak frame carved by hand'], ['An iron frame forged by dwarves', 'the iron frame forged by dwarves'],
    ['An ivy-covered gold frame', plain], ['A gold frame', 'the gold frame'],
    ['A weathered driftwood frame bound with rope', 'the weathered driftwood frame bound with rope'],
    ['A wide silver picture frame with carved snowflakes', 'the wide silver picture frame with carved snowflakes'],
    ['A gold frame with carved leaves', 'the gold frame with carved leaves'],
  ] as const) assert.equal(words(text), wanted, text);
  for (const covered of ['with leaves covering the lower left corner', 'partly blocked by a polar bear']) {
    assert.ok(removalWords(readDirection(`Quiet harbor at night. A gold frame ${covered}.`)).frame.startsWith(`Remove the gold frame ${covered} in the middle of the picture,`), covered);
  }
});

void test('repetitive text of the maximum length parses quickly', () => {
  const fill = (text: string) => text.repeat(Math.ceil(8192 / text.length)).slice(0, 8192);
  const inputs = [
    'a' + ' '.repeat(8190) + 'b', 'a ' + ' '.repeat(8180) + 'on left', 'a,' + ' '.repeat(8189) + 'b', 'a' + '\n'.repeat(8190) + 'b',
    ...['a', '-', 'a-', ',', ', ', '.', '. ', ':', 'a: ', 'a ', 'a, ', 'and ', ' and a', 'with a ', 'a with ', 'on the left ', 'a lamp on the left and ',
      'on each side ', 'one on the left ', 'two ', 'two lamps and ', 'the ', 'far ', 'four ', 'gold and ', 'frame ', 'a frame and ', 'gold frame, gold ',
      'lamps on a ', 'flanked by ', 'flanking the ', 'opening ', 'no ', '5x', '5 ', 'a tall, ', 'art ', 'is ', 'stands on the ', 'on the left, a fox stands ', 'a fox stands in front of the ', 'in front of the left '].map(fill),
    'a lamp with ' + fill('dew '), 'two lamps on ' + fill('wet '), 'four ' + fill('wet '), 'on the left, a ' + fill('fox stands '), 'on the left, a fox stands in front of the ' + fill('wet '), 'flanked by ' + fill('gold '),
  ];
  for (const input of inputs) {
    // Take the best of three, so a pause on a busy CI host doesn't count.
    const elapsed = Math.min(...[1, 2, 3].map(() => {
      const start = performance.now();
      readDirection(input);
      return performance.now() - start;
    }));
    // A parse of these takes about 30 ms. Quadratic backtracking took 800.
    assert.ok(elapsed < 300, `${JSON.stringify(input.slice(0, 40))} took ${Math.round(elapsed)} ms`);
  }
});

void test('a style names the medium only when the words describe one', () => {
  const region = { x: 0, y: 0, width: 100, height: 200 };
  const prop = (direction: string, name = 'Left subject') => propDirection({ name, region }, direction, true);
  for (const direction of ['A garden with a fountain styled like a dragon.', 'A temple in gold and bronze style.']) {
    assert.match(prop(direction), /^Stylized painted game asset/);
  }
  assert.match(prop('A temple in Art Deco style.'), /^Art Deco style game asset/);
  assert.match(prop('A summer beach scene in cartoon style.'), /^Cartoon style game asset/);
  assert.match(prop('A quiet harbor.', 'A watercolor fox'), /^Game asset illustration of A watercolor fox\./);
  assert.match(propDirection({ name: 'Prop', region: { ...region, width: 300 } }, 'A quiet harbor.', true), /its width filling/);
});

void test('a name without words falls back to the default for its layer', () => {
  const region = { x: 0, y: 0, width: 100, height: 200 };
  assert.match(propDirection({ name: '...', region }, 'A quiet harbor.', true),
    /illustration of one freestanding ornamental object\..*this theme: A quiet harbor\.$/);
  const scenery = sceneryDirection('...', 'A quiet harbor.');
  assert.equal(scenery, sceneryDirection('Background', 'A quiet harbor.'));
});
