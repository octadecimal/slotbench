# Idea planning rule coverage

Each row maps a requirement in [The agent's rules](https://github.com/octadecimal/slotbench/blob/730cc201478e67de3884b9377b0b7eb366e1c9b3/docs/plans/scenaria-whole-game.md#the-agents-rules) to the prompt shared by both model sources.

| Plan requirement | Prompt |
| --- | --- |
| Keep subject, mood and time of day. Move removed details into another field or leave them out. | [General rules](idea.ts#L129) |
| Adapt conflicting wishes and report each field, original words and reason, including a replaced room or street and an omitted event. | [General rules](idea.ts#L129) |
| Preserve user-set fields and every other field during a single-field suggestion. Keep the title separate and omit titles, logos and lettering from painted descriptions. | [General rules](idea.ts#L129) |
| Write painted descriptions in English, the title and reasons in the idea's language, and original quotes and supplied names verbatim. | [Language](idea.ts#L131) |
| Describe open ground, distant setting and light in order. Use the listed ground materials and move indoor, water, air and space ideas to the nearest open ground. | [Ground](idea.ts#L135) |
| Keep scenery distant and towns on the horizon. | [Distant scenery](idea.ts#L136) |
| Exclude people, crowds, traffic, vehicles, animals and moving or flying things. Exclude the listed words and express neon through colors. | [Place exclusions](idea.ts#L137) |
| Keep buildings, halls, stages, machines and screens out of the place field. | [Place exclusions](idea.ts#L138) |
| Name one plain art style. Omit artist, studio, game and film names. | [Art style](idea.ts#L139) |
| Name three colors. For a dark scene, including dusk, include a bright warm color and warm ground light. | [Colors](idea.ts#L140) |
| Use a solid surround with one or two details and the word “surround” at either end. Omit people, creatures, plants, neon, bulbs, screens and housings. For machine themes, replace chrome or polished metal with wood, leather or painted boards. | [Frame](idea.ts#L142) |
| Describe a small figure with a body word, a bright garment or handheld object in a named contrasting color, standing and facing the viewer. | [Figure](idea.ts#L144) |
| Choose one figure, on its own feet on the ground. It cannot sit, ride, fly, swim or stand on another object. | [Stance](idea.ts#L146) |
| Replace living objects with a person or animal from the theme. | [Living objects](idea.ts#L147) |
| Omit writing from clothing. | [Clothing](idea.ts#L148) |
| Start the side piece with “a separate” and describe one solid, wide-based object on the ground, about shoulder high. | [Side piece](idea.ts#L150) |
| Avoid poles, low or flat objects and anything much larger than the figure. | [Shape and size](idea.ts#L152) |
| Choose an object that does not repeat the scenery. | [Separation from scenery](idea.ts#L153) |
| Omit writing. Include a machine with a dial or buttons only if named in the idea and described as “with no lettering”. | [Writing and machines](idea.ts#L154) |
| Propose ten distinct themed symbols and choose six. Each name has two or three words, starting with a color or a material that implies a bright color. Only selected symbols must differ in color and outline. | [Symbol names and counts](idea.ts#L156) |
| Use solid, handheld objects. Omit scenes, people and living creatures. Figurines are allowed. | [Symbol subject](idea.ts#L158) |
| Exclude writing and numbers, all listed objects that carry them, and use related substitutes. | [Symbol exclusions](idea.ts#L159) |
| Use strong bright colors, each distinct among the six. Apply the daytime allowance and exclude black, gray, dark brown and bone white from dark scenes. | [Symbol colors](idea.ts#L160) |
| Use distinct outlines, with at most one ball-like and one long thin symbol among the six. | [Symbol outlines](idea.ts#L161) |
| Avoid thin and lacy symbols and all listed examples. | [Symbol thickness](idea.ts#L162) |
| Avoid repeating the host or side piece. | [Symbol repetition](idea.ts#L163) |
| Keep supplied names and IDs, choose up to six and report each selected rule violation. | [Supplied symbols](idea.ts#L165) |
| Show every response field with its type, including a single string for colors. On retry, correct the reported fields and return the complete object. | [Response instructions and example](idea.ts#L167), [retry data](idea.ts#L183) |

## Rendered instruction checksums

SHA-256 hashes the UTF-8 bytes of the runtime strings, with LF line endings and no BOM. The shared rules string ends at the example's closing brace. The subscription agent file also contains its YAML header and ends with one LF. Both sources use the same rules on the initial request and retry. The retry adds a `feedback` array to the compact JSON user message.

For these request examples, the idea is the button mender sentence from the prompt. The grid is five columns by three rows and the form defaults are used. The sample retry comes from a reply containing only `{"colors":["Cobalt","Coral","Spring green"]}`. The subscription stdin record wraps that same user message as a stream JSON event and adds one LF.

| Runtime bytes | UTF-8 bytes | SHA-256 |
| --- | ---: | --- |
| Shared rules and example | 7,343 | `f7084f04c0b058f8af3abf8f60d3e636b26ffb8569f2ea09302a6d0120c218b9` |
| Subscription agent file | 7,477 | `44aecd873b44a82987e9008ee0559e56bd0199eaddc7826eb40a4ecfaebd10df` |
| Initial user message | 150 | `299b261f4d0024548c7e7752dae4b47f77c29b3b44768443332fb2e9205d2734` |
| Initial subscription stdin record | 210 | `a05c005cee7f39c233272fa09c5e34a58fec91b5f385c2326f24597f5cca4e5f` |
| Retry user message | 906 | `7bbfa7be3b7d9496827d6cb6acbe499d509b3257f8a1c3100830fd32e3fe57aa` |
| Retry subscription stdin record | 988 | `a4782933168aae0dcb31362a28ac50d22852a8d7b58581e2d2fddc8cea517c15` |
