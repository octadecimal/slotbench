# Verify the first editable scene

## Synthetic checks

With dependencies and Chromium installed, run in `apps/scenaria` `npm run build` and
`npm run test:browser -- tests/browser/journeys.spec.ts tests/browser/journey-entrypoints.spec.ts`.
The browser tests create
two projects from public fixture prompts. The fixtures generate different
colors through the real concept, build, and refinement handlers. A fresh build
uses an independent background, frame and two prop images. The tests check
the recorded workflow family for each role and verify that the registered
frame mask leaves the entire approved opening clear. They use temporary
SQLite, isolated artwork, real HTTP and SSE, and no image service.

The browser compares the live Pixi canvas at native resolution with the
worker's CPU composite. The fixtures use integer texel scaling to keep
nearest-neighbor comparisons reproducible across renderers. The full-frame
check covers registered pivots and effects at the chosen integer scales.
Fractional-scale and rotated views can still hit sampling ties. The tests
measure each of the 15 cells, the unobstructed plate, the moved and hidden
props, linked effects, both opposing mask changes and both old and new
variant footprints. The cobalt replacement's visible center and bottom
edge are also checked against the saved placement. The synthetic plate
verifies complete coverage and registration with known background pixels.
The fixture checks registration and composition. Real background cleanliness
and art direction still require inspection.

The outage test stops and restarts the Nest API while an independent worker
connection finishes a build. The same tab reconnects and catches up from the
saved job snapshot. The check does not establish that missed SSE events were
replayed. With the synthetic provider unavailable, the same project can be
reopened, edited and saved. A whole-prop cobalt recolor finishes locally,
retains the mask, effects and placement, and leaves the scenery unchanged.
An explicit design request waits for image generation. When the browser
goes offline, an edit stays pending until reconnect. The test checks that
the edit saves and the missed candidate appears without reloading. It also
drops a save reply after SQLite commits it and verifies that retrying does
not create a second revision.

The packaged entry point test starts the built API and worker as separate
processes. A local HTTP double returns correlated workflow history and
synthetic PNGs to the real ComfyUI adapter. The worker handles a concept,
an approved build and a prompted candidate. Concept, background, frame
and props render without a raster upload. The prompted reference-guided
candidate submits the sole upload. The test holds the plate response while
restarting the API process and uses the existing session to check the same
running job. Releasing the response lets the original worker finish the scene.

To try these fixtures from Home, run
`node --import tsx tests/journey-preview.ts synthetic` after building.
Sign in as `artist` with password `test`. The launcher prints the loopback
URL and its private temporary directory. Stop with Ctrl+C or create a
`stop` file inside that directory. The launcher removes its synthetic data.

## Private artist checklist

Use an isolated local Desktop preview with the existing loopback ComfyUI,
the [curated workflow dependencies](../../libs/scenaria/provider/README.md), and the
editor and API from the same revision. Material changes also need
`flux1-dev-controlnet-union-pro-2.0.safetensors` in ComfyUI's ControlNet
folder. Without it, only those changes are blocked. After `npm run build`, with
`SCENARIA_COMFY_ORIGIN` set in the process environment, run
`node --import tsx tests/journey-preview.ts desktop`. Sign in as
`artist` with password `test`. Keep the preview and its files private.
Ctrl+C or the instance's `stop` file closes the preview and retains
the generated evidence in its private directory.

1. From Home, submit a Temple of the Sun prompt. Check the generated painting,
   then toggle Exact grid. Adjust the opening and crop regions until the
   5 × 3 cells fit the painted frame. Approve Build Scene.
2. Solo Background. Check that the independent scenery has continuous ground
   and does not contain painted props, a frame or symbols. Put all five roles
   back on the canvas. Inspect all four frame rails, the opening and every
   cell. Compare both props with the approved direction for identity, size
   and contact. Move and resize one prop and hide the other. Check the
   revealed scenery and whether the glow and shadow follow the moved prop.
3. On the moved prop, use Refine cutout with Keep and Remove. Compare the
   candidate in Isolated and In scene views, then apply. Describe how the
   finished prop should look, such as one with a wider pedestal. Before
   applying the generated candidate, check the placement, direction and shape
   of the requested change. Confirm that the prop stays anchored and that the
   surroundings outside both footprints stay the same.
   Switch to the original and back under Artwork variant. In a separate
   comparison, request a whole-prop color change such
   as “Make this cobalt blue” and check that the color changes while the
   silhouette and contact hold. Keep both candidates available to inspect
   after reopening.
4. Return to Home, close the scene and reopen it. Check the same hierarchy,
   draw order, grid, pose, masks, visibility, variants, prompt log, flags and
   completion summary. Edit again. Repeat with a fresh theme supplied by the
   owner and verify that changes to one project leave the other intact.

Record each step as pass, fail or pending, along with workflow versions,
retries, manual corrections and visible differences. Keep private prompts
and imagery in the trusted stack. Both themes need acceptable artwork and
isolation from first prompt through reopen, using only the Scenerra UI.

For a separately recorded directed rehearsal, keep the original Home prompt.
After reviewing the concept, open **Edit** in **Build plan**. Select each prop,
the frame and the background, and set **Element name** for each role. Describe
the depicted props' identity, color and material, the frame's material and
ornament, and the empty environment. Set the artwork crops and the exact
opening, then choose **Done**, **Build Scene** and **Confirm build** before
leaving the page. Record the manual direction and placement separately from
the results with default names. The synthetic journey checks that all four
names reach the frozen approval and the saved generation requests.
The name field requires a nonblank value after trimming and has no
per-element character cap. The draft request uses a 96 KiB body limit,
and the worker clips each final generation prompt to 8,192 UTF-16
code units. **Done** closes editing. Approval is the step that saves the
draft, so reloading before confirmation can discard the changes.

## Acceptance report

| Journey | Evidence | Result |
| --- | --- | --- |
| Synthetic themes and recovery | Playwright browser journeys, pixel comparisons and packaged loopback test | Pass locally. This verifies wiring, persistence and registration with deterministic images. Artistic acceptance requires the two live journeys. |
| Temple of the Sun baseline | Desktop ComfyUI through Scenerra | Completed the UI steps through reopen and another edit. Assembly and prompted fidelity failed the artistic check. |
| Temple of the Sun repeat | Fresh engineering prompt with the v2 defaults | Completed the UI steps. The plate and prop contact improved. Frame and prompt fidelity still failed. |
| Midnight Arctic Conservatory | Second engineering-selected theme with the v2 defaults | Completed the UI steps. Background, frame and prompt fidelity failed. |
| Temple and Conservatory follow-up | Two fresh engineering projects with Local fill and separate direct color and design requests | Both completed the UI steps. The frames and direct color passed the observed checks. Local fill and generated design fidelity still failed. |
| Temple and Conservatory boundary-fill follow-up | Two fresh engineering projects with Local fill v4 and registered design v3 | Both reopened with saved edits and color variants. Frame completeness, Local fill and requested design details failed the visual checks. |
| Temple and Conservatory support-recovery follow-up | Two fresh engineering projects with frame extraction v4, Local fill v5 and registered design v4 | Both builds retained four visible rails. Direct color and saved edits survived reopen. Local fill and requested redesign details still need work. |
| Independent background and redesign continuation | One independent background retry, one guided Keep and Remove correction, and one further prompted design per existing engineering project | Retained the Conservatory background and its separate finder. The Temple alternatives still fell short of the intended artwork. |
| Named-background Temple rehearsal | A fresh engineering project with an explicitly named background and one independent retry | Retained a cleaner, thematically consistent courtyard alternative. The ramp redesign still missed the requested geometry. |
| Independent-layer builds | Engineering used fresh isolated projects with an independent plate, frame and two props | The editable scenes and runtime grids reopened with saved moves and visibility. Background isolation and artwork fidelity remained open. |
| Integrated Temple rehearsal | Engineering ran the complete live UI path on the integrated tree | Assembly, refinement controls and saved state worked. The guided cutout recovered only a fragment of the plinth, and the redesign omitted the requested turquoise disk. |
| Owner-supplied Beach theme | Engineering ran the live UI on the owner-supplied theme | The initial build stopped on prop overlap. Editing the plan recovered the same project through reopen and another edit. The redesign added an attached leaf pointing left instead of right. Owner acceptance remains open. |
| Temple and Beach with separated layer directions | A script drove both complete journeys through the UI with default element names | Both builds completed on the first attempt with clean backgrounds and whole props. Every UI step ran in three rounds. Structural redesigns, some frame edges and the third round's cutout edits still missed. Owner acceptance remains open. |

### Temple of the Sun baseline · 20 December 2026

| Step | Result | Observed in Scenerra |
| --- | --- | --- |
| Concept and approval | Pass | Generated one painting, toggled Exact grid, fitted the 5 × 3 opening, adjusted the frame and both prop crops, named the two guardians and approved revision 2. |
| Assembly and layout | Fail | All 15 cells drew. Most carved rails were missing and the background left a smooth rectangle and light spill where the doorway had been. Background Solo showed that both prop sites were filled. Moving and widening one guardian carried its glow with it. Hiding the other exposed continuous floor and wall without a duplicate statue. The shadow was too subtle to assess separately. Both props showed tight lighting warnings. The missing rails had no frame flag. |
| Guided and prompted variants | Guided pass, prompted fidelity fail | Marked Keep and Remove, reviewed the candidate in Isolated and In scene, and applied it. The next prompt produced a visible replacement with a gold collar, but it was muted blue-green, omitted the pedestal and shifted the apparent contact point. The inspector kept the same X, Y and scale, and the surrounding scenery looked unchanged by eye. Switched to the original and back to the prompted candidate. |
| Reopen and edit | Pass for observable scene state | Closed the tab and reopened from Home. The hierarchy, reel grid, hidden guardian, selected candidate, both other versions, refinement controls, flags, completion summary and prompt log returned. Moved the left guardian again and saw Saved. The UI did not expose a byte-level comparison of the recovered masks or isolation; the synthetic checks cover those. |

The rehearsal followed the pinned `flux-concept/v1`, `flux-empty/v1`,
`biref-cut/v1`, `guided-mask/v2` and `flux-variant/v1` workflow path.
Submitted one concept, one build, one correction and one prompted variant.
There were zero manual retries. The UI exposed manual actions and final
results. Per-layer automatic retry counts and fallback provenance remain unknown.

### Repeat rehearsals with base `e50c71e` · 20 December 2026

Both runs used the isolated Desktop stack through Scenerra's UI. Engineering
selected both fresh prompts. Owner acceptance and the owner-supplied theme
remain pending.

| Step | Temple of the Sun repeat | Midnight Arctic Conservatory |
| --- | --- | --- |
| Concept and approval | Pass. Generated a gold doorway and separate sphinxes. Used Exact grid and adjusted the opening and all three subject crops before approving revision 2. The painting itself had no distinct bottom rail. | Pass. Generated a four-sided silver frame, telescope and separate winter urn against aurora-lit glass. Used Exact grid and corrected the opening and all three crops before approving revision 2. |
| Assembly and layout | Fail. All 15 cells drew. The plate filled the prop sites without obvious duplicates and reduced the doorway artifact to faint mottling. It also changed the wall lighting and added potted plants. The extracted frame had ragged side and top edges and a missing bottom rail. The editor flagged both restored rails and the missing bottom rail. The right sphinx lost its pedestal during extraction. Moved and resized the left sphinx and hid the right. Its glow followed and the revealed floor and wall were continuous. | Fail. All 15 cells drew. Frame ornament returned on all four sides, with visible gaps and broken sections. The plate filled the prop sites and gave them a continuous floor, but replaced the aurora and glass with an interior and a large gray panel behind the reels. The editor flagged rail recovery and a smooth rectangle. Moved and resized the telescope and hid the urn. The telescope's glow followed and neither revealed prop site showed an obvious duplicate or hole. |
| Guided correction and prompted variant | Guided pass, prompted fidelity fail. Compared and applied a Keep/Remove candidate in both views. The prompted replacement was blue with a gold collar and a full pedestal, an improvement over the baseline. Its head and pedestal design changed. The visible pedestal reached the floor at a similar height and the numeric placement and scale held. The surrounding scenery looked unchanged in comparison. Switched to the original and back. | Guided pass, prompted fidelity fail. Compared and applied a Keep/Remove candidate in both views. The new telescope gained a red band, a cross brace and a hanging attachment. The entire tube did not turn red. The scale, placement and apparent floor contact held, and the surrounding scenery looked unchanged. Switched to the original and back. |
| Reopen and edit | Pass for observable state. Reopened the project from Home after closing the tab. The hidden right sphinx, grid, hierarchy, three variants, scale, flags and Chat summary returned. Saved another move and verified it again after editing the conservatory. | Pass for observable state. Reopened from Home after closing the tab. The hidden urn, grid, hierarchy, three variants, scale, flags and Chat summary returned. Saved another telescope move. The independent Temple project kept its selected replacement and placement. |

Both paths used the configured `flux-concept/v1`, `flux-empty/v2`,
`biref-cut/v2`, `guided-mask/v2` and `flux-variant/v2` defaults. Each run
submitted one concept, build, guided correction and prompt variant.

- Temple's one manual Regenerate frame retry used the pinned frame repair
  default `flux-variant/v1`. The candidate showed a thin right rail, returned
  only a partial top and still lacked a complete bottom rail. Kept the
  original frame.
- Conservatory's one manual Local fill retry used `flux-plate/v2`. It brought
  back the aurora and glass around the opening, but left broad horizontal
  streaks across the three removal regions. Kept the original plate.
- Time from submitting to observing the results in the UI, rounded up to
  roughly five seconds, was within 45 seconds for the Temple concept,
  60 for its build, 20 for its correction and 80 for its variant.
  The conservatory was within 70, 100, 55 and 80 seconds respectively.
  Its Local fill candidate was first inspected within about 155 seconds.
  These observations include queueing and inspection delay.

The repeat establishes that the revised workflow can surface the problems
and preserve projects through reopen. The generated assembly and the two
prompted replacements still need better artistic fidelity. Live visual
comparison covers what the UI exposes. The automated journey checks cover
mask bytes and changes outside the edited footprints.

### Local fill and direct color rehearsals with base `93376e8` · 20 December 2026

Engineering submitted two fresh projects through Scenerra on the isolated
Desktop stack. Both concept prompts explicitly requested four rails and a
continuous bottom bar. The Conservatory is an engineering theme. The
owner-supplied theme and owner acceptance remain pending.

| Step | Temple of the Sun | Midnight Arctic Conservatory |
| --- | --- | --- |
| Concept and approval | Pass for the planned structure. The first concept had a continuous, thin bottom rail and two separated sphinxes. Used Exact grid, corrected the opening and all three crops, and approved the plan. | Structure pass after two concept variations. The first concept drew the window without a separate frame. The second drew an arch and clipped the telescope. The third gave the frame four complete rails and a usable telescope, but replaced the midnight sky with daylight and added a second urn. Used Exact grid and corrected the opening and all three crops before approval. |
| Assembly and layout | Frame and placement pass, Local fill fail. All 15 cells drew inside an intact four-sided gold frame. The plate preserved the original wall and floor around the removal areas. Solo exposed a pale, object-filled panel behind the frame and hard seams at both old prop sites. The sphinx moved and resized with its glow. Hiding the right sphinx revealed a visible patch at its former location. | Frame and placement pass, Local fill fail. All 15 cells drew inside the four-sided frame. Solo revealed duplicated window geometry and flower pots inside the removal areas. Moving and resizing the telescope carried its glow. Hiding the right urn revealed a rectangular pane patch. The subtle contact shadows could not be judged separately in either scene. |
| Whole-background retry | Compared and applied the independent regeneration. Solo showed a continuous turquoise wall and floor with the invented objects gone. It traded the original block wall, stone paving and shadows for a plain wall, a different floor texture and window-like shadows. | Compared the independent regeneration and kept the original plate. The retry replaced the glasshouse with a painted wooden veranda. The default plate's seams and duplicate objects remained. |
| Keep and Remove, then whole-prop color | Compared and applied the guided candidate in Isolated and In scene views. The direct cobalt request recolored the sphinx and its plinth, kept the silhouette and contact visually fixed, and left the surroundings unchanged by eye. | Compared and applied the guided candidate in both views. The direct red request recolored the entire telescope and tripod. The outline, feet and surrounding scenery appeared unchanged. |
| Distinct prompted design | Fidelity fail. The generated sphinx changed its head and color and kept approximate floor contact. The requested two-step sandstone base and gold collar were absent, and the apparent wing treatment was ambiguous. | Fidelity fail. The generation produced a brass scope and carved wooden stand. The tube was nearly horizontal, there was no distinct finder, and the feet and floor contact changed. |
| Reopen and independence | Pass for observable state. Switched between the original and generated design. Reopened from Home after closing the tab. The hidden sphinx, selected background, four prop versions, settings, flags and prompt history returned. Saved another move and verified it again after the other project changed. | Pass for observable state. Switched between the original and generated design, closed the tab, reopened from Home, and saved another move. The hidden urn, four prop versions, settings, flags and prompt history returned independently. |

The configured workflow path was `flux-concept/v1`, `flux-plate/v3`,
`biref-cut/v3`, `guided-mask/v2`, `guided-color/v1`, and
`flux-variant/v2`. Each project submitted one explicit whole-background
retry using `flux-empty/v2`. Layer-level automatic retries remain unknown
from the UI.

| Time from submission to observed result | Temple | Conservatory |
| --- | ---: | ---: |
| Concept or variation | ≤65 s | ≤85 s, ≤40 s, ≤55 s |
| Scene build | ≤80 s | ≤80 s |
| Guided correction | ≤35 s | ≤45 s |
| Whole-prop color | ≤15 s | ≤15 s |
| Generated design | ≤85 s | ≤50 s |
| Whole-background retry | ≤115 s | ≤125 s |

Times are rounded observation bounds and include queueing and inspection
delay. The UI observations cover the visible assets and comparison
views. The synthetic tests check mask bytes, exact plate pixels, and
isolation outside the edited footprints. These rehearsals leave artistic
acceptance open for both scenes.

### Boundary fill and registered design rehearsals with base `38bea9b` · 20 December 2026

Engineering created two fresh projects through the Scenerra UI on the isolated
Desktop stack. Both concepts asked for a separate four-sided frame with a
continuous bottom rail. The Conservatory remained an engineering-selected
theme. The owner's fresh theme and hands-on acceptance are pending.

| Step | Temple of the Sun | Midnight Arctic Conservatory |
| --- | --- | --- |
| Concept and approval | The first concept had four gold rails and two distinct foreground subjects. Its opening was tall and the plinths ran up to the side edges. One variation changed the courtyard palette and retained a tall opening. Approved the first concept after fitting all 15 cells and correcting the frame and both prop crops. | The first concept used the conservatory window as the opening and drew two urns. The first variation delivered a frame in daylight and omitted the telescope. The second variation supplied four silver rails, one urn and a slanted telescope with three feet. It changed the glass conservatory into a paneled room and clipped the telescope at the left edge. Approved it after fitting all 15 cells and correcting all three crops. |
| Assembly and layout | The cells fit the saved opening, but the build retained only fragments of the frame. The cutouts lost both plinths. The background kept much of the turquoise masonry and paving. Solo exposed softened areas and visible breaks in the masonry lines and across the floor near the old prop sites. Moving and scaling the sphinx carried its glow. Hiding the falcon exposed a vertical patch. | The cells fit the opening, but the four rails were missing from the rendered scene. The telescope and urn remained selectable and separate. Solo showed dark rectangular transitions at the former subjects and softened or interrupted panel and baseboard lines. The telescope's glow moved with it, and hiding the urn exposed a patch across the baseboard and floor. |
| Plate and frame retries | Compared one Local fill retry. It continued more of the block joints, but soft patches and a sharp shadow transition remained. Compared one Regenerate frame candidate. It restored a visible top and right rail, with a thin bottom edge that still failed the four-rail check. Kept the original plate and frame selected. | Compared one Local fill retry. It restored more molding detail but left dark seams at the old prop sites. The Regenerate frame job was blocked with an artwork or opening check failure. Kept the original plate and frame selected. |
| Cutout correction | Keep recovered portions of the missing sandstone plinth. Reviewed the result in Isolated and In scene and applied it for the following steps. The recovered lower edge was scalloped, so the correction remained visually rough. | All three feet were visible before refinement. Deliberately removed a small section of one foot, then used a separate Keep correction on the same source to restore it. Reviewed both modes and applied the restored version. The eyepiece remained clipped at the source edge. |
| Generated redesign | The candidate changed the sphinx's body and head, dropped the plinth entirely and left the statue visibly above the floor. The requested two steps were absent. | The candidate darkened the telescope and kept the main tube angled with three feet near its earlier contact. The generated fitting was too short to read as the requested parallel finder scope. |
| Direct color | On the corrected original, cobalt recolored the statue and the recovered plinth. The visible outline, contact and effects held. | On the corrected original, red recolored the telescope and tripod. The three feet, tilt and visible surroundings held. |
| Reopen and independence | Switched among the original, corrected and generated designs, then kept the separate cobalt variant selected. Closed the tab, reopened from Home and saved another move. The position, hidden falcon, variant selection, Chat, flags and summary were still present after editing the other project. | Switched among the original, corrected and generated designs, then kept the separate red variant selected. Closed the tab, reopened from Home and saved another move. The new position, hidden urn, variant selection, Chat, flags and summary survived another reopen. |

In the Temple project, the grid overlay remained visible after switching
concept directions and toggling it off. Reloading and selecting the first
concept restored normal grid review before approval.

The configured workflow path was `flux-concept/v1`, `flux-plate/v4`,
`biref-cut/v3`, `guided-mask/v2`, `flux-variant/v3` for fresh masked
designs and `guided-color/v1` for direct color. Each project requested
one Local fill retry and one ordinary Regenerate frame retry
(`flux-variant/v1`). Neither project requested an independent whole-background
retry. Automatic layer retry counts were unavailable from the UI.

| Observation from submission | Temple | Conservatory |
| --- | --- | --- |
| Concept and variations | ≤35 s, ≤30 s | ≤145 s, ≤165 s, ≤105 s |
| Scene build | ≤75 s | ≤65 s |
| Local fill retry | ≤165 s | ≤175 s |
| Frame retry | Candidate ≤160 s | Blocked ≤175 s |
| Guided correction | ≤25 s | Remove ≤30 s, Keep ≤35 s |
| Generated redesign | ≤120 s | ≤50 s |
| Direct color | ≤75 s | ≤15 s |

These are rounded bounds from visible UI observations, including time spent
on the other project and waiting in the shared queue. The live review
checked visual separation and persistence. The synthetic journeys check
exact pixels, masks, reel cells and isolation outside the edited footprints.
Both live journeys reached a saved, reopened scene. Frame completeness,
background continuity and prompted design fidelity still need improvement
before artistic acceptance.

### Support recovery and frame extraction rehearsals with base `74f1487` · 20 December 2026

Engineering used two new projects in the Scenerra UI on a separate private
Desktop stack. Both concepts were fresh and the first direction was used
for each. The owner received a separate test preview with its own data.
These results record the engineering projects. The owner's theme and
artistic assessment remain pending.

| Step | Temple of the Sun | Midnight Arctic Conservatory |
| --- | --- | --- |
| Concept and approval | Turquoise masonry, a continuous gold frame and separate statues on plinths. The opening was nearly square. Corrected the opening and all three subject crops, then fit all 15 cells with Exact grid. | Blue aurora, a silver frame with a visible bottom rail, a brass telescope and the selected right urn. The concept also drew a second urn on the left and appeared to give the telescope a fourth foot. Corrected the opening and all three subject crops, then fit all 15 cells. |
| Frame and layout | All four gold rails remained visible around the fitted cells. The initial cutouts omitted most of both plinths. Moving and scaling the sphinx carried its glow and hiding the falcon exposed the old right-hand patch. | All four silver rails remained visible around the fitted cells. The telescope separated cleanly enough to move and scale with its glow. Hiding the selected urn exposed the old right-hand patch. The other urn was still present in the scenery. |
| Local fill | Background Solo showed continued horizontal masonry lines, a large smooth area behind the frame and pronounced vertical streaks near the prior plinths. One Local fill retry kept the streaks and smooth areas. Retained the original plate. | Background Solo showed a dark flat area behind the frame, doubled mullions and rectangular remnants over the old prop sites. One Local fill retry changed some of the edge detail while the doubled lines and streaks remained. Retained the original plate. |
| Guided correction | Keep recovered most of the sandstone plinth. The recovered edge was scalloped and included some foliage. Compared it in Isolated and In scene and applied it as the source for the design and the independent color check. | The original telescope cutout retained the visible tube, eyepiece and feet. Used it as the source for redesign and color. |
| Generated redesign and Mark source | The generated cutout retained the sphinx and a full sandstone pedestal with a projecting staircase. The staircase had more than the two requested treads. Mark source showed the same staircase and base, so the mismatch in tread count came from generation. The retained base appeared to meet the floor at the saved placement. | The candidate retained an angled main tube and a tripod-like base. Mark source showed the same single brass tube and a dark bracket below it. The requested separate parallel finder above the tube, with visible open space between the tubes, was absent from the source. The new silhouette kept a similar scale and contact. |
| Direct color | Cobalt changed the visible sphinx and retained plinth while preserving the outline, placement and glow by eye. The bright plinth face remained light. | Red changed the telescope and its feet while preserving the outline, contact and surrounding scene by eye. |
| Reopen and independence | Switched among the existing variants, then kept the separate cobalt variant selected. Reopened from Home, moved the prop again and confirmed the saved edit and hidden falcon after editing the other project. | Switched among the existing variants, then kept the separate red variant selected. Reopened from Home, moved the prop again and confirmed the saved edit, hidden urn and selected variant on a further reopen. |

Both generated Mark source views were inspected before marking. Neither
showed a missing source feature that another Keep pass could recover.
The configured workflows were `flux-concept/v1`, `flux-plate/v5`,
`biref-cut/v4`, `guided-mask/v2` for the Temple correction,
`flux-variant/v4` for both designs and `guided-color/v1` for direct color.
Each project used one manual Local fill retry. Neither required a frame
retry or requested an independent whole-background retry.

| Observation from submission | Temple | Conservatory |
| --- | --- | --- |
| Concept | ≤40 s | ≤70 s |
| Scene build | ≤80 s | ≤105 s |
| Local fill retry | ≤155 s | ≤85 s |
| Guided Keep correction | ≤25 s | Unneeded for this cutout |
| Generated redesign | ≤70 s | ≤65 s |
| Direct color | ≤65 s | ≤40 s |

These are rounded UI observation bounds, including queue time and time
spent inspecting the other project. Two save observations exceeded the
initial automation wait. Both edits later showed Saved and survived a new
Home reopen. The live checks compared visible contact and separation.
The synthetic checks cover exact masks, rendered pixels and registration.
The complete rails and retained Temple pedestal improve on the previous
observations. Background continuity and precise redesign fidelity still
block artistic acceptance.

### Independent background and redesign continuation · 20 December 2026

Engineering reopened the same two private projects from the `74f1487`
rehearsal. Each received one **Regenerate entire background** retry
(`flux-empty/v2`), one correction with both Keep and Remove
(`guided-mask/v2`), and one additional prompted redesign
(`flux-variant/v4`). The owner preview used a separate project store.

| Step | Temple of the Sun | Midnight Arctic Conservatory |
| --- | --- | --- |
| Independent background | In Solo the new plate removed the streaked removal areas and showed no old statue silhouettes. It replaced the masonry and stone paving with a plain wall and wooden boards. Pots, foliage and hanging lamps added new detail at the exposed prop sites, with broad diagonal shadows across the room. In the composite the scene read as a different courtyard. Kept the existing plate. | In Solo the new plate replaced the doubled panes with continuous glazing and a coherent night view. The exposed prop sites had no visible duplicate urn, tripod remnants or panel seams. The view changed to mountains and trees, with a reflective floor and warm light at the window base. The composite kept the cool conservatory feeling, with clear space around the telescope and visible rails. Applied the independent plate and retained the earlier plate as an alternative. |
| Guided correction | Used Remove on part of the fringe and Keep along the right plinth edge. The correction trimmed some foliage and retained more of the base, with visible scalloping and some attached foliage. Reviewed Isolated and In scene and applied the correction. | Used a small Remove stroke beside an outer foot and Keep on the two foot edges. In the comparison the tripod outline and visible contact were substantially unchanged. Applied the correction after reviewing Isolated and In scene. |
| Redesign and Mark source | The shorter prompt produced a pedestal with three visible treads. The full pedestal and treads were present in both the cutout and the saved source overlay. Its left edge was straight and close to the crop boundary. The requested count remained unmet. Kept the guided correction selected and retained the redesign for comparison. | The shorter prompt produced a separate finder above the main tube, with both ends visible and open space between the two tubes. The saved source overlay and isolated cutout both showed the finder and its gap. The main tube kept a similar tilt and floor contact looked stable in the composite. Kept this redesign selected. |
| Saved reopen | The guided sphinx, prior color and design variants, original plate and hidden falcon remained independent of the Conservatory edits. The saved pose, hierarchy and issue flags returned. | The independent plate, two designs, prior color, saved pose and hidden urn returned together. The open frame and prop remained independently selectable. |

Both post-redesign Mark source views were inspected before any marks.
On reopening from Home, the Glow and Shadow layers remained under each
prop, and the glow was visible in Solo. Separate shadow visibility stayed
unconfirmed. The flags, redesign prompts and completion summaries
returned with the saved projects. The old plate and color variants
remained available for comparison.

| Observation from submission | Temple | Conservatory |
| --- | --- | --- |
| Independent background candidate | ≤170 s | ≤185 s |
| Keep and Remove candidate | ≤35 s | ≤35 s |
| Additional redesign candidate | ≤100 s | ≤115 s |

These bounds include queueing and time spent comparing the other project.
The Conservatory results passed the visible finder and background checks
for this rehearsal. The Temple stairs, background and cutout edge still
need work. Owner-supplied artistic acceptance remains pending.

### Named-background Temple rehearsal · 20 December 2026

Engineering created one new private Temple project on the same
`74f1487` runtime. Before approval, the **Build plan** inspector
exposed **Element name** after opening **Edit** and selecting
**Background**. The name described the visible turquoise masonry,
sandstone portal and paving, palms and warm sunlight. It persisted
through approval and appeared in the background hierarchy, inspector
and retry comparison. The generic field label gives no indication
that the approved name supplies scenery guidance. The longer label
wrapped in the hierarchy.

| Step | Observed result |
| --- | --- |
| Concept and assembly | The first direction included a gold frame with four rails, two separate statues on complete bases, palms and a sandstone portal. Corrected the opening, frame and both prop crops. Exact grid fit all 15 cells. The assembled frame retained four visible rails, with less outer ornament along the sides. |
| Local fill and reveal | Background Solo kept the palette, palms and broad paving lines. The former frame area became a smooth rectangle with streaked masonry and a hard light transition. Moving and scaling the sphinx and hiding the falcon exposed smearing around the old prop sites, especially on the right. |
| Independent background | Compared one **Regenerate entire background** candidate in Solo and In scene. It kept turquoise and warm walls, palms, coherent sunlight and pale paving and cleared the original remnants and streaking. It changed the masonry facade into smoother surfaces and added an arched green door and sconces. The door appears behind the runtime symbols. Applied the cleaner plate on this engineering project and kept the original available. |
| Prop and effects | The glow was visibly aligned with the moved sphinx in Solo. The linked Shadow layer could be hidden and shown independently, and visibility was restored. Its separate contribution was faint in the composite. Keep and Remove produced a candidate with small added fragments beside the lower plinth. Compared it in Isolated and In scene and kept the original cutout selected. |
| Structural redesign | Requested a broad smooth ramp under the seated sphinx. The visible Mark source showed a light, flat-topped pedestal. The requested continuous incline was absent. The cutout retained the black platform and omitted the light stone beneath it. The result also turned the sphinx more sideways. Retained the candidate as an alternate and restored the original artwork selection. |
| Saved reopen | The named independent background, moved sphinx, hidden falcon, retained variants, flags and prompt log returned from Home. The earlier Conservatory project retained its separate telescope pose and plate. |

The concept was first observed within 25 seconds and the scene build
within 80 seconds. The independent background, guided correction and
redesign were first inspected within 90, 60 and 100 seconds, respectively.
These bounds include queueing and time spent editing and inspecting the
scene. No concept variation or additional plate or redesign retry was
requested.

This run used a fresh source image and a single background name. A
matched comparison with the generic name would be needed to isolate
the effect of naming. The earlier engineering failures still stand.
The owner theme and artistic acceptance remain pending.

### Independent-layer engineering rehearsals · 20 December 2026

The initial release in #89 used `flux-scenery/v1` for the plate and
`flux-artwork/v1` for the frame and props. New approvals after #91 use
`flux-artwork/v2` for the frame and props. Saved builds retain their
recorded workflows. A scoped UI rehearsal of the initial release completed
with one automatic frame retry after its initial aperture could not be
registered. All four rails and 15 runtime cells were visible. The independent
plate had continuous ground and no visible removal streaks. The frame
retained pale backing along the upper inner edge, and the props were too
small to read at normal editor scale.

A separate engineering rehearsal of the pre-merge `flux-artwork/v2` candidate
completed on the first attempt for each layer. The opening had four visible rails
and a clear upper inside edge. The two independently editable props had more
visible coverage, with similar color and silhouette. They differed in identity
from the concept. Background Solo exposed foreground objects painted into the
plate. They remained visible after hiding the separate artwork layer. The plate
showed continuous scenery without visible streaks at the inspected scale.

Both completed rehearsals verified the runtime grid, Background Solo, prop
movement and visibility, and saved state after reopening from Home. They did
not repeat the entire refinement and redesign checklist. These are engineering
observations. The two artist acceptance journeys remain pending.

### Directed independent-layer rehearsals · 20 December 2026

Engineering used Edit plan to set four names from each generated concept
and align the frame, props and opening before approval. Both rehearsals
used `flux-scenery/v1` and `flux-artwork/v2`. The merged worker reproduced
the archived rehearsal's request text, workflow, seed and geometry for
the Temple scenery and all three frame attempts. It also reproduced both
planned prop requests, which the blocked build never dispatched.

| Check | Directed coastal theme | Directed Temple of the Sun |
| --- | --- | --- |
| Concept and plan | Named the two separable subjects, ornate frame and empty landscape. Approved their placement and the 5 × 3 opening. | Named both statues, the frame and the empty courtyard from the painting. The concept had no distinct bottom rail, so the approved crop left room for an independent rail. |
| Background, frame and props | Background Solo showed clear scenery. The frame retained four ornate rails and left all 15 cells visible. The props were distinct and broadly matched their named identities. | The plate retained continuous paving but included a baked portal and several statues. All three frame requests executed and downloaded. Local registration rejected each because it could not measure a four-sided opening. The worker stopped after its two automatic retries and kept the plate preview. |
| Editing and saved state | Moved and resized one prop and hid the other. The glow followed the moved prop. The separate shadow was too faint to establish visually. Applied a guided correction and switched among the three retained artwork variants. The visibility, placement, selection, prompt log and flags returned after reopening, and another edit saved. | Reopening recovered the blocked approval and plate preview. Without an editable scene, the grid, prop edits, effects, refinements and saved-scene checks remained pending. |
| Prompted design | The candidate's apparent contact held. It omitted the requested addition and changed the color. Kept the guided correction selected and retained the design for comparison. | Pending. |

Offline inspection of the three saved Temple frame outputs showed a doorway
and both statues in all three RGB images. The alpha channel removed most of
the frame in two attempts. The other retained both statues and discarded a
section of the top rail. Replaying registration reproduced the failure at
left inner rail detection on each output, before fitting to the approved crop.

These are engineering results. The default-name and directed runs used
separately generated concepts, so the visual differences do not isolate the
effect of naming. The two artist acceptance journeys remain open.

### Integrated Temple and Beach UI rehearsals · 20 December 2026

Engineering ran both themes through the Scenerra UI with the existing Desktop
provider. The owner supplied the Beach theme. The workflows were
`flux-concept/v1`, `flux-scenery/v1`, `flux-artwork/v2`, `guided-mask/v2`
and `flux-variant/v4`, with local `guided-color/v1` for both recolors.

| Check | Temple of the Sun | Beach |
| --- | --- | --- |
| Assembly and editing | All four rails and 15 cells were visible. Solo showed continuous scenery behind the separate props. The moved and resized prop carried its linked effects, though the shadow was faint. | The initial build staged the plate and frame, then stopped at the first prop after two automatic retries. All three generated cutouts overlapped the approved reel opening. In **Edit plan**, engineering moved both prop regions clear of the opening and kept the frame and exact grid aligned. The corrected build completed on its first attempt in the same project. The original staged files were retained. All four rails and 15 cells were visible. Moving and resizing one prop and hiding the other revealed continuous scenery. |
| Guided cutout and redesign | Compared and applied the guided cutout, which recovered only a small fragment of the plinth. The redesign omitted the turquoise disk in the provider output. Its thin support was lost in the processed cutout. | Compared and applied a guided cutout that retained the stem. The redesign added a large green leaf attached to the scarlet apple's stem. The leaf pointed left in the provider output and the cutout. The requested direction was right. |
| Local color, isolation and saved state | The cobalt variant retained the silhouette and placement. Reopened from Home and saved another edit. | The cobalt variant retained the silhouette and placement. Reopened from Home and saved another edit. Both projects retained their separate placements, visibility and selected variants. |

For both projects, guided cutout, redesign and local color kept the saved prop
anchor. CPU before-and-after comparisons found zero changed pixels outside
the old and new prop and effect footprints. The build recovery and editing
checks passed for the observed scenes. Temple's plinth and disk and Beach's
leaf direction missed their visual checks. Owner acceptance remains open.

### Integrated continuation · 20 December 2026

Engineering repeated the original Home prompts on private tree `2a0d5d1`,
combining master `b9b8662`, provider `a2c0f14` and Slice 22 `f11a82b`.
Both projects completed the editing flow through saved variant switching,
closing, reopening and another edit. The owner supplied the Beach theme.
These results record engineering observations and leave owner acceptance open.

| Check | Temple of the Sun | Beach |
| --- | --- | --- |
| Assembly and layout | All four rails and 15 cells were visible on a continuous courtyard plate. The initial sphinx cutout omitted its plinth. The moved and resized sphinx carried its linked effects, and hiding the falcon revealed continuous paving. | Both prop crops cleared the opening before approval, and the build completed on its first attempt. The independent beach plate stayed continuous after moving the apple and hiding the foliage. All 15 cells were visible, with a gap in the frame's lower rail. |
| Guided cutout and appearance | Full-face Keep marks restored the plinth as one connected piece, with a pale scalloped fringe. Remove reduced coverage on 53 previously covered pixels. The first appearance request interrupted while waiting for Desktop history. One explicit UI retry after Desktop restarted preserved the plinth, but the requested turquoise disk was absent in the generated RGB and the cutout. | Keep reinforced the stem. Remove reduced coverage on 116 previously covered pixels and left small notches at the apple's base. The redesign smoothed its base and added an attached pale green leaf. It pointed left in the provider image and cutout despite the rightward request. |
| Local color and persistence | Local cobalt retained the guided silhouette bounds and placement. The original, guided, redesigned and color variants survived reopening. | Local cobalt retained the guided silhouette bounds and placement. The four variants, hidden foliage and saved re-edit survived reopening and subsequent edits to Temple. |

Each applied candidate retained its prop anchor. CPU comparisons found zero
changed pixels outside the union of the old and new prop and effect
footprints. The earlier Temple plinth and disk misses and Beach build
recovery and direction miss remain part of the evidence.

#### Beach lower rail diagnostic

The generated RGB showed continuous molding along the bottom rail. Its
native segmentation matte already had a 173-column run without alpha of
128 or higher under the opening. Replaying the saved frame through
registration reproduced the published matte byte-for-byte. Neither the
opening clearance nor the backing fringe pass changed that native run.
The registered rail had 185 such scene columns across its full 50-pixel
depth and 206 in the 15-pixel warning band just below the aperture. A
40-column run was fully transparent through the whole depth. The approved
621 × 373 aperture itself remained clear. The worker kept the rail warning
on the frame and completed the build.

On the finished scene, select the flagged frame, choose **Retry method**
→ **Extract again**, then choose **Retry element**. This queues a candidate
using the retained registered RGB and the same crop and opening. **Saved
method** and **Regenerate frame** both repeat independent artwork
generation for this record. An offline replay supplied the old matte to
the extraction postprocessor in place of a fresh segmentation reply.
Its existing rail recovery restored 8,170 pixels and closed the measured
gap with zero alpha across all 231,633 aperture pixels. The candidate still
reported automatic rail restoration for review.

#### Beach lower rail recovery · 20 December 2026

Engineering returned to the same completed Beach project on `2a0d5d1` and
chose **Retry method** → **Extract again** → **Retry element**. The single
Desktop `biref-cut/v4` extraction resegmented the registered frame RGB.
The live result reported 20,829 restored pixels. The 206-column gap in the
saved frame's lower warning band dropped to zero in the candidate. All four
rail bands were continuous at the review threshold, the 231,633-pixel
aperture stayed transparent and all 15 symbols remained unobstructed.

Engineering compared the four rails in Isolated and checked the exact grid
in the full scene before applying. After closing and reopening from Home,
the recovered frame remained selected and the original gapped variant was
still available. The grid, layer order, placements and other selected
artwork matched the preceding saved scene. The separate Temple project
kept its revision. The original rail-gap report and the automatic
restoration notice remain in the history. The Beach leaf direction and
Temple disk remain open artistic checks.

#### Supplemental material and pattern redesigns · 20 December 2026

Engineering used the saved Temple and repaired Beach projects on
`2a0d5d1` for one additional `flux-variant/v4` UI request each at the
current default denoise of 0.74. Both provider calls completed on the first
attempt. These requests tested conspicuous appearance changes distinct
from the earlier Temple disk and Beach leaf direction.

| Check | Temple of the Sun | Beach |
| --- | --- | --- |
| Requested change | Polished ivory marble on the sphinx body, with subtle gray veining and the existing pose and sandstone plinth preserved. | Golden-yellow apple skin with broad red stripes, preserving the fruit shape and brown stem. |
| Observed in both views | The requested ivory and veining were absent in the provider RGB and the cutout. The sphinx remained dark blue-green. The pose and plinth remained recognizable. | The apple stayed predominantly scarlet with fine yellow flecks and a yellow crown. The broad red stripes across yellow skin were absent. The rounded body and stem remained, while the leaf from the previous variant disappeared. |
| Decision | Inspected both views and switched between current and candidate. Kept the previously selected variant. | Inspected both views and switched between current and candidate. Kept the previously selected variant and recovered frame. |

The preview comparisons changed 37,839 Temple pixels and 31,130 Beach
pixels. Both kept the saved anchor and changed zero pixels outside the
union of the old and new prop-and-effects footprints. After closing and
reopening, both candidates were available for comparison and the earlier
artwork remained selected. Engineering saved another position edit in each
project and verified that the Beach frame recovery persisted.

The supplemental material and pattern requests missed their visual checks.
The earlier disk and leaf direction failures remain recorded. Artist
acceptance remains open.

#### Offline appearance follow-up · 20 December 2026

The bounded Kontext feasibility runs used the same two requested edits on
saved artwork outside Scenerra. The regional runs kept RGB and alpha intact
outside the editable mask. Both missed the requested appearance.

| Method | Temple of the Sun | Beach |
| --- | --- | --- |
| Regional Kontext | The turquoise addition clipped into a patch. Alpha was identical to the input, silhouette IoU was 1.000 and contact delta was 0. | One rightward leaf appeared detached from the stem. Silhouette IoU was 0.860 and contact delta was 0. |
| Full-context Kontext | The plinth disappeared. Silhouette IoU was 0.477. | The result had two detached leaves. Silhouette IoU was 0.809. |

Each method passed zero of two visual checks. These runs remain feasibility
evidence outside the UI acceptance checklist. The production workflow and
defaults stayed the same.

### Current Workbench check with base `c56962d` · 23 December 2026

Engineering rechecked the journeys after UI Revision v2 and the Scenaria
rename. On `3d6e493`, whose application code matches `c56962d`, lint, types,
build, 816 Node tests and the five journey and packaged entry point browser
cases passed. The full browser suite passed 255 of 258 cases. The other three
timed out under 16 workers and passed when repeated with two. The
[packaged recovery rehearsal](https://github.com/octadecimal/scenerra/actions/runs/51424374902)
passed on a tree identical to `c56962d`.

One engineering-directed theme then ran on a private loopback preview with
Desktop ComfyUI. A script drove the Scenaria UI, so this is not an acceptance
run. The prompt asked for a sandstone temple courtyard, a gold frame with four
rails and two sphinxes on plinths.

| Step | Observed result |
| --- | --- |
| Default element names | Fail. Four builds across three generated concepts stopped at the first prop after two automatic retries, including one after moving the crops with **Edit plan**. The plate and frame stayed staged and the plan stayed editable. Logging the last concept showed the silhouette check rejecting all three prop outputs. One inspected output from the first concept held a very small statue in a large empty canvas. |
| Named props | Pass for assembly. After naming both props in **Edit plan**, the next build completed without a retry. The frame kept four rails, all 15 cells drew and one prop carried a tight crop warning. |
| Background | Fail. The generated plate still painted small sphinxes and extra statues behind the separate props. |
| Edit and local color | Pass. Hid one prop, moved the other, ran “Make this cobalt blue”, compared and applied it. The recolored prop kept its outline and placement by eye. |
| Reopen | Pass for observable state. A new browser showed the hidden prop, saved position, applied variant and Chat history, and saved another move. |

The workflows were `flux-concept/v1`, `flux-scenery/v1` and `flux-artwork/v2`,
with local color. Default-named props and background isolation carry forward
with the earlier fidelity failures. A second theme, guided Keep and Remove and
a generated redesign were not repeated. Both artist journeys remain open.

### Layer direction comparison · 24 December 2026

This comparison explains the two failures of 23 December and tests the fix.

**Cause.** The worker sent the whole concept prompt to every layer. The
retained outputs of the 12 rejected props held two small statues or fragments
of a courtyard, because each prop request still asked for "two" statues in
their setting. The silhouette check rejected them correctly and hasn't
changed. The background request carried the same phrase and painted the same
statues. The canvas and crop weren't at fault.

**Inputs.** Three themes ran on the real provider: Temple of the Sun, the
owner-supplied Beach theme, and a short beach theme that names no objects.
Each had a background, a left prop and a right prop, with three seeds, for 54
runs. It covered no frames, although frame requests changed too. The UI
rehearsals below exercised those. The old and new requests shared seeds, sizes, workflows
(`flux-scenery/v1` and `flux-artwork/v2`), settings and local checks. Only
the request text differed.

**Manual steps.** None for either method. Every element kept its default name.

| Measure | Old request | New request |
| --- | --- | --- |
| Temple props accepted by the silhouette check | 2 of 6, each covering about 7% of the image | 6 of 6, covering 16 to 34% |
| Beach props accepted by the silhouette check | 2 of 6, both with a frame around the apple | 6 of 6, each a single apple or leaf fan |
| Short beach props accepted by the silhouette check | 6 of 6 | 6 of 6 |
| Temple backgrounds with statue copies | 3 of 3 | 0 of 3 |
| Beach backgrounds with apple copies | 3 of 3 | 0 of 3 |

**Trade-offs.**

- With the short theme, the old request gave more recognizable beach items,
  such as an umbrella and a bucket. The new one gives whole but plainer
  ornaments and jars. A follow-up tried two more thematic wordings on the
  short beach theme and a plain temple courtyard. On the beach theme both
  brought back mounds of sand, clipped bases or stray backdrop, so the
  current wording stays.
- The background can still add objects of its own when the theme names none.
  Parasols and deck chairs appeared in 2 of 3 short beach backgrounds with
  the old request and 1 of 3 with the new one.
- An object that the prompt mentions without a clear position still reaches
  the background, unless it is a counted pair such as "with two statues".
- A concept variation that lists only objects leaves the background without
  a theme.

These are engineering results. The owner's merge approval adopts the change.

### Temple and Beach with separated directions · 24 December 2026

A script drove both complete journeys through the Scenaria UI on a private
loopback preview with Desktop ComfyUI, in three rounds with fresh projects.
Round 1 ran the first version of the change. A later change taught the parser
counted pairs without a position, golden frames and "a statue on each side".
It left both journeys' requests identical. Round 2 ran on that code, but its
two prompts don't use the added wording, so it didn't exercise the change.
Round 3 ran after the parser was rewritten to take a prop or frame out of the
prompt only when its place is clear. The text of all eight layer requests for
the two journeys was byte-identical before and after the rewrite, so the
earlier provider results still apply to them. Round 3 repeats those requests
with new seeds. The [placement wording check](#placement-wording-check--24-december-2026)
covers prompts whose requests did change.

These are engineering rehearsals. A script can't count as an artist run. Every
project kept the default element names and used the Home prompts recorded for
the 23 December Temple check and the earlier owner-supplied Beach run. The
Desktop preview now enables the material redesign route approved in D41.
Earlier rehearsals ran without it.

| Step | Temple of the Sun | Beach |
| --- | --- | --- |
| Concept, grid and plan | Rounds 1 and 2 passed. The painted frames were nearly square, so the approved opening was set wider and all three crops moved to suit it. In round 1, a variation that asked for a wider frame lost the frame and wasn't used. Round 3 was partial. The concept showed a doorway with no bottom rail and four statues, so the opening and crops were set by hand. | Rounds 1 and 2 passed. The first concept had four rails and both objects. Fitted the opening and all three crops to it. Round 3 was partial. The concept had four rails with shells, but painted a second apple beside the leaf. |
| Build with default names | Pass on the first attempt in every round, in 75, 79 and 172 seconds. Round 3 shared the GPU with another check. | Pass on the first attempt in every round, in 82, 88 and 337 seconds. Round 3 shared the GPU with another check. |
| Background alone | Pass in every round. Continuous ground with no statues, frame or symbols. | Pass in every round. Continuous sand and sea with no apple, frame or symbols. |
| All five roles | Rounds 1 and 2 passed with a visible mismatch. Four rails, 15 clear cells and two whole sphinxes on plinths. The two are generated separately, so their faces and plinths differ. In round 2 the right one was much smaller on a taller plinth. Round 3 failed on the frame edge: a row of dark blocks stayed under the top rail. The two sphinxes again differed in design and scale. | Partial. Four rails, 15 clear cells and a whole apple. Round 1 left thin remnants under the top rail and omitted the shell crests. Round 2 had a clean frame with shells, but one broad leaf instead of a fan. Round 3 had four rails and a whole leaf fan, but the fan stood on a small trunk, the edge under the top rail was rough and the corners were closer to scrollwork than shells. |
| Move, resize and hide | Pass in every round. The glow followed the moved prop, and the hidden prop revealed finished scenery. The shadow is faint. | Pass in every round, with the same faint shadow. |
| Keep and Remove | Rounds 1 and 2 passed. Removed a small headdress ornament. In round 1 the first marks sat on the plinth's edge and pulled in a crumb of backdrop, so they were redone. Round 3 was partial. The marks cut a ragged notch into the headdress instead of a clean edge. They weren't redone. | Rounds 1 and 2 passed. Shortened the stem. In round 1 the first marks were too narrow and left it ragged, so they were redone. Round 3 was partial. It shortened the stem but left stray specks above it. The marks weren't redone. |
| Structural redesign | Fail in every round. The result was still a sphinx, but the pedestal was not clearly wider. Rounds 1 and 2 also lacked the two requested steps. The round 3 pedestal already had two steps, and the redesign changed the face instead. | Fail. Asked for a large leaf pointing right. Round 1 gave a small one pointing right. Round 2 gave a clipped sliver pointing left. Round 3 gave a thin leaf pointing right. |
| Material redesign | Pass in every round when worded "this prop". Structure Control gave white veined marble and kept the design. In round 1, "the statue" used the default method and replaced the sphinx with a different figure. | Rounds 1 and 2 passed for polished gold. In round 1, polished brass came out pale and matt. Round 3 was partial. The apple turned metallic and kept its shape, but the gold was pale. |
| Local color | Pass in every round. Cobalt kept the outline and shading. | Pass in every round. In round 3 it also colored the specks left by the cutout edit. |
| Switch, close, reopen and edit | Pass in every round. Every artwork version, the hidden prop and Chat returned, and the reopened canvas matched pixel for pixel. Saved another edit. | Pass in every round. The new edit also survived a reload. |
| Independence | Pass in every round. Editing it left the Beach revision unchanged. | Pass in every round. Editing it left the Temple revision unchanged. |

The refinement tools produced six candidates in each round 1 project and four
in each round 2 and round 3 project. CPU renders of the saved scenes before and after
every variant change found zero changed pixels outside the edited prop's old
and new footprints. No job needed an automatic retry.

The workflows were `flux-concept/v1`, `flux-scenery/v1`, `flux-artwork/v2`,
`guided-mask/v2`, `flux-variant/v4`, `flux-control/v1` and
`guided-color/v1`.

Still open from these runs:

- **Structural redesigns** don't reliably follow the request. The Beach leaf
  direction remains a miss.
- **Material wording.** The route recognizes "this prop", "it", the whole
  element name with or without its side, or the name's last word. With a
  default name, "the statue" falls back to the method that ignores materials.
  A prop named "Left sphinx statue" accepts "the statue" but not "the sphinx".
  Say "this prop" when unsure.
- **Matched pairs** can differ in design and scale because each prop is
  generated on its own.
- **Frame remnants.** In rounds 1 and 3, a cast shadow under the generated top
  rail survived the backing cleanup in part. The frame wasn't flagged, so the
  inspector offered no retry. A fix changes the frame extraction and needs its
  own workflow version and comparison.
- **Cutout marks.** The scripted marks need a wide margin around the part to
  remove. Narrow ones left ragged edges or specks in rounds 1 and 3.

### Placement wording check · 24 December 2026

Nine prompts from the review, most of which the parser used to garble, ran
directly on the real provider with the final request text, two seeds each and
no manual steps. Seven tested the background with both props. Two tested the
background with the frame. That made 50 images. All of them were inspected.

| Check | Result |
| --- | --- |
| Props accepted by the silhouette check | 28 of 28, each a single object |
| Props that match the named object | 24 of 24. The path prompt names no prop, so its four are themed ornaments. |
| Backgrounds without copies of the named props or a frame | 18 of 18 |
| Scenery kept in the background | The sandstone courtyard, winding village path, golden sunset, warm sunlight and drifting clouds all appeared. |
| Raw frame cutouts with four whole rails and a clear opening | 1 of 4. The app then trims and fits each frame, so the next table measures that result. |

Visible misses:

- One clock-workshop background painted slot machines and black bars with
  mock lettering. The other had mock signs. The request already omits both.
- Neither clock showed 12:00. The request now carries the time correctly.
- The golden falcon was a natural bird with orange feathers in all four images.
- Small specks stayed near one apple-prompt leaf.
- Both raw "a golden frame" cutouts lost rails and kept a patch of backdrop in
  the opening. One bronze frame kept its backdrop.
- One misty-garden background grew small pines that resemble the bonsai prop.

**Frames.** The two frame prompts were then compared across three versions of
the frame text: before this work, after the first version of this change, and
now. Each used the same four seeds, size and settings and passed through the
app's own frame registration.

| Frame text | Accepted by registration | Appearance |
| --- | --- | --- |
| "a golden frame", identical in all three versions | 2 of 4 | The two accepted frames had slightly rough inner edges. The other two lost rails before registration. |
| "a carved bronze frame, warm sunlight on ancient stone", the text before this fix | 2 of 4 | Both kept a wide gray band inside the opening. One rejected image was a stone column. |
| "a carved bronze frame", the text now | 4 of 4 | Four whole rails each, with minor flecks on one inner edge. |

Keeping the sunlight in the scenery helps the frame as well as the background.
A plain golden frame still fails as often as before, so a build that
asks for one can stop at the frame. More ornament in the wording may help, but
that wasn't tested. The sample is small, with one prompt for each case.

These are engineering results. The owner's merge approval adopts the change.

### Frame cutout comparison · 25 December 2026

No candidate won, so the app keeps today's frame cutout and nothing changes for
artists. The [plan](../plans/generation-fidelity.md#slice-1-compare-frame-cutouts)
sets the rules. Five candidates were scored on the 51 kept paintings. The fifth
passed every requirement there, then failed on the 12 new paintings.

**Order.** Twelve new paintings were generated first with the unchanged request:
golden, carved bronze and white stone frames, each with seeds 9401 to 9404. The
kept paintings were then marked, the limits checked against today's cutouts and
frozen, and four candidates scored once each. The fourth failed. The owner then
allowed a fifth and last candidate, with the limits, marks and scoring code
unchanged. It was frozen, scored once on the kept paintings and passed. The
warning was built on the kept paintings and frozen with it. Only then were the
new paintings viewed, marked and scored once, with today's cutout and the fifth
candidate. Nothing was tuned afterwards.

**Marks.** Of the 51 kept paintings, 33 have four whole rails on a plain
backdrop, four have whole rails on a busy backdrop, and 14 don't have four whole
rails. Both edges of the 37 whole frames were traced with a snapping helper,
then checked and corrected on enlarged overlays. A second, independent marker
traced five paintings without seeing the first traces. Both markers were
automated, not people. Over 38,228 edge points, 95% agree within 2.9 px, 90%
within 2.6 px and 99% within 6.5 px. The 95% figure is 2.7 px for outer edges
and 4.0 px for inner edges, so inner edges are the less certain ones. The edge
limit is 3 px.

The 12 new paintings were traced the same way, once. All have a plain backdrop
and four unbroken rails. Four are cropped by the picture's edge, two of them
white stone slabs with no outer edge in view. A third golden or bronze frame
also loses the tips of its corner ornaments. They count as whole, as three
cropped kept paintings did, with the picture's edge as their outer edge. So all
eight golden and bronze paintings qualify.

**Limits.** Every table in this section was scored with the scoring code as
frozen, which is
[the version in commit 318a8ba](https://github.com/octadecimal/scenaria/blob/318a8ba4f9dd90ff0994b78009572a36907a9805/tests/frame-scoring.ts).
[Today's scoring code](../../apps/scenaria/tests/frame-scoring.ts) has the same limits and two
corrections made after the results were known, described under
[Scorer corrections](#scorer-corrections). All corrections in this list came
before any candidate ran.

- The first check flagged four frames that had been judged clean. Their traces
  had cut off dark rims and knobs, so every trace was reread and 13 were
  corrected against the paintings.
- Inner edges get one extra pixel, because a mark sits on a painting pixel up
  to 1.5 scene pixels wide.
- The warning must catch backdrop bands longer than 8 px, as the plan says. The
  first version looked for bands deeper than 8 px.
- An inner edge is compared with the marks up to 3 px along the side as well as
  across it, so that sloping ornament isn't counted as a fault. This was in the
  code when the limits were frozen, but this list left it out until a review
  found it. It lets an edge that slopes at 45° sit about 5 px from its mark, and
  a narrow tooth of ornament can split one band of backdrop into two that are
  each short enough to pass.

Today's cutouts then failed on all 13 frames with a fault found by eye and
passed on all 13 judged clean. Of six borderline frames, three failed.

**Kept paintings.**

| Method | Rejected | Fell back | Other accepted frames with a fault | Other accepted frames without a fault |
| --- | --- | --- | --- | --- |
| Today's cutout | 19 | Not applicable | 16 | 16 |
| 1. Second trial's method | 16 | 6 | 14 | 15 |
| 2. Edges read from many lines at once, lost rails filled from the painting | 16 | 5 | 13 | 17 |
| 3. As 2, with edges found by hue and straight outer edges filled | 16 | 5 | 7 | 23 |
| 4. As 3, with one outer edge per side and trimmed fills | 16 | 5 | 3 | 27 |
| 5. As 4, with the outer edge placed by three more rules | 16 | 5 | 0 | 30 |

Candidate 4 failed on three frames, two of them golden seeds. Each fault was at
the outer edge and one pixel past the limit. Registration stretches a thin rail
to about twice its painted size, so an error of one or two painting pixels at
the outer edge passes the limit. Candidate 5 changed three things, none of which
names a painting, seed or description:

- A straight outer edge that lands in a dark line in shade moves to the middle
  of that line.
- Where most of a side's outline sits at one depth, half-covered pixels are
  kept up to that depth. Elsewhere they are kept where they continue a
  neighbouring line's sharp outline and differ in colour from the backdrop.
- A dent in the outline is filled only from the first pixel that differs in
  colour from the backdrop beyond the edge.

The other 27 clean frames kept their scores, and four of them changed by a few
pixels.

**New paintings.** Each was scored once.

| Method | Rejected | Fell back | Accepted with a fault | Accepted without a fault |
| --- | --- | --- | --- | --- |
| Today's cutout | 6: two golden, four white stone | Not applicable | 5 | 1 |
| Candidate 5 | 4, all white stone | 0 | 6 | 2 |

Candidate 5 accepted all eight golden and bronze paintings and cleaned one that
today's cutout breaks. Of its six faulty frames, one golden frame that is
cropped by the picture lost parts of all four rails. Three bronze frames keep a
dark band of shadow under the whole top rail and shadow outside the outer edge.
One golden frame keeps shadow outside, and one frame of thin rods keeps a 15 px
strip outside.

**Candidate 5 against each requirement.**

| Requirement | Result |
| --- | --- |
| No accepted frame fails, in either set, unless it fell back | **Fail.** Kept: 0 of 30 fail. New: 6 of 8 fail. |
| At most five kept paintings fall back | Pass, 5. Two are clean, one lacks part of a rail and two keep backdrop. |
| Paintings without four whole rails are rejected | Pass, 14 of 14 kept. No new painting lacks whole rails. |
| Kept paintings that are clean today are still accepted | Pass, 16 of 16 |
| All four golden seeds are accepted | Pass, 4 of 4, all without a fault. Today accepts two. |
| At most two kept rejections with whole rails on a plain backdrop | Pass, 1, a pale frame on a pale wall |
| At most one new golden or bronze rejection, and no fallback | Pass, 0 rejected and 0 fell back, of 8 that qualify |
| White stone, reported only | All four rejected by both methods |
| Warning catches every missing rail and backdrop band | **Fail** on candidate 5's new cutouts. See below. |
| Warning flags at most 1 in 5 clean frames | Pass. See below. |

**Warning.** The check reads the rails from the painting as candidate 5 does and
compares a cutout with that reading. It was tried in three versions on the kept
paintings before the freeze.

| Cutouts | Missing rails and bands caught | Clean frames flagged | Rough edges |
| --- | --- | --- | --- |
| Today's, kept | 11 of 11, including Round 3 Temple | 2 of 14, leaving out two it can't read | 5 of 5 flagged |
| Candidate 5's, kept | 3 of 3, all fallbacks | 0 of 30. Two clean fallbacks are always flagged. | None to flag |
| Today's, new | 5 of 5 | 0 of 1 | None |
| Candidate 5's, new | **0 of 6** | 0 of 2 | None |

On a cutout that candidate 5 made itself, the check compares the cutout with the
same reading that produced it. It can therefore report only a fallback, and it
missed all six of candidate 5's faulty new frames. It needs a reading that
doesn't depend on the cutout it checks.

**Trade-offs.** The candidates were tuned on the same 51 paintings that score
them. The traces were also used during tuning, to measure how far detected edges
were off and to locate faults. For candidate 5 that included edge offsets and
colour profiles at the marked edges, on about 17 unscored versions. It also
included, for each version, counts of cutout pixels farther than 2.5, 3.5 and
4.5 px beyond the marked outer edge, and of rail pixels cut away at those
depths. 3.5 px is the scorer's own cutoff for the outer edge, and the outer edge
is where candidate 4 failed. Those counts lacked only the scorer's run length,
so each version was close to being scored at the outer edge before the one
recorded score. Candidate 5's clean result on the kept paintings is therefore
weak evidence, as the new paintings show: 30 of 30 clean on the kept set and 2
of 8 on the new one. The new paintings were traced once, after the freeze, and
their inner edges under a cast shadow are the least certain marks. The outer
edge has no extra pixel for the painting's grid, although the reason given for
inner edges applies there too. This was noticed only after candidate 4 had been
scored, so the frozen limit stands.

#### Scorer corrections

A review after the results found two faults in the scoring code. Both are
corrected in today's code, and the limits are unchanged.

- A rail cut short couldn't be found on a side where the marked rail reaches
  the edge of the crop, because depth was measured only to unmarked pixels
  inside the crop. Everything beyond the crop now counts as unmarked. The check
  for a missing or streaky rail already stopped 3 px before the crop's edge and
  didn't need the change.
- An inner edge that started early in some places and late in others was held
  to the limit once for each direction, so it could be wrong along up to 4% of a
  side, or for 16 px in a row. Both directions now share the one limit in the
  plan, and the result still names each kind.

The corrected code was then run once on the cutouts already saved, for today's
method and all five candidates on the kept paintings, and for today's method
and candidate 5 on the new ones. This was a diagnostic made after the results
were known. It decides nothing and nothing was tuned from it. One frame changes:
a kept frame whose right rail runs off the painting was scored clean for
candidates 2 and 3 and is cut short along 18 px and 14 px there. Candidate 2
would have 14 faulty frames and 16 clean, and candidate 3 would have 8 and 22.
No verdict changes for today's cutouts, candidates 1, 4 or 5, or any new
painting, so the outcome is the same.

No cutout or warning code is committed, because none won. These are engineering
results, not artist acceptance.

### Frame request comparison · 25 December 2026

[Slice 5 of the generation fidelity plan](../plans/generation-fidelity.md#slice-5-compare-frame-requests)
painted frames four ways and ran today's cutout on every painting. The app
didn't change. `apps/scenaria/tools/trial-requests.ts` builds each arm's request and graph
from the app's own wording and workflows, and fits and cuts with the app's own
functions. Its tests hold a Today frame and a prop at the app's size to the app's result
byte for byte on synthetic paintings. The owner's pick on the sheet is the decision.
These are engineering results, not artist acceptance, and they recommend no
arm.

**Pilot.** Two throwaway concepts, an ice palace and a jungle gateway: the two
concept pictures, two backgrounds and 22 frame paintings, none counted.

- All four arms keep the plan's wording. Style with room was reworded twice.
  Neither rewording widened the margin beyond what a change of seed does, and
  each had one rejection where the plan's wording had none.
- Style with room left backdrop on every side of the frame in 4 of 4
  paintings, about 2% to 9% of the picture and not the tenth it asks for. On
  the gateway a painted patch of ground reached the left edge both times,
  though the posts stayed clear. It didn't thicken the rails.
- Kontext gets the approved crop. A crop padded by a tenth pulled in the wall
  beside the gateway and added a stone base. Neither crop pulled in a prop.
- Kontext's two seeds differed more than expected in how large the frame was
  painted.

**Inputs.** Eight concepts written for this test, each generated once with
`flux-concept/v1` at 1152 × 672 px with the seed shown, and an empty
background from the app's scenery request with the seed plus 100.

| Concept | Seed | Scene | Style stated | Frame | Lacks |
| --- | --- | --- | --- | --- | --- |
| c2 | 9502 | Candy kingdom | Polished cartoon | Default name, pink frosted finish with gumdrop studs | None |
| c3 | 9503 | Coral reef | Watercolor | Named: coral with pearl and shell ornaments | Bottom rail |
| c4 | 9504 | 1920s casino lounge | Art deco | Default name, polished brass finish with sunburst inlays | None |
| c5 | 9505 | Viking fjord | Low poly | Named: carved oak with iron studs | None |
| c6 | 9506 | Mountain shrine | Ukiyo-e | Default name, red lacquered finish with gold trim | None |
| c7 | 9507 | Frontier town | Comic book | Default name, weathered wood finish with rope trim | None |
| c9 | 9509 | Graveyard | Ink wash | Named: wrought iron with thorn vines | Bottom rail |
| c12 | 9512 | Circus ring | Paper cut | Named: red velvet curtains with gold tassels | Bottom rail |

Each concept also names a prop on the left and one on the right. The concept
texts stay with the private evidence.

Twelve concepts were written. Two showed no frame to take a region from and
were replaced before the freeze. Two more, written to lack a rail, came out
with four and weren't used. No arm painted any of the four.

Regions are 560 to 1152 px wide and openings 414 × 420 to 1004 × 446 px.
Today and Style painted at a long
side of 768 px, Style with room at 960 and Kontext at 1024 from the approved
crop, with seeds 9601 and 9602: 64 paintings, each painted once, none retried
or dropped. The concept texts, regions, every request, the seeds, the runner,
the scoring code and the limit were hashed before the first counted painting.

**Manual steps.**

- Regions and openings were taken by eye on a 50 px grid, and the rails each
  concept lacks were marked by hand.
- Every painting was marked by eye from the uncut picture before its cutout,
  scene or score was opened: whole rails, edges cut off by the picture,
  scenery or shading brought in, and the opening. The runner cuts as it
  paints, and its accepted or rejected lines for the first 12 paintings had
  been read before those were marked.
- The 36 accepted frames with four rails were traced on the uncut painting:
  the outer edge from a hand-read box, with color tests for watercolor, comic
  and ink frames, and the opening from a hand-read box or the enclosed
  backdrop. Shadows and washes were kept out by hand. Every trace was checked
  on an overview before any score ran, and the traces were hashed.
- After the first score, each flagged frame was compared with its painting.
  Eight of the 36 traces were wrong in one of three ways and were corrected:
  an opening edge set at the foot of a shadow (c4, Style with room), an
  opening edge 2 px inside a rail (c5, Style), and backdrop enclosed between
  branch and rail filled in as rail on all six traced thorn frames of c9. The
  same step ran on the two rope frames of c7 and left their traces unchanged.
  No verdict changed: the same six frames were clean before and after.
- Two accepted frames have no four whole rails and weren't traced: a lattice
  that runs off every edge of the picture (Style with room, c6) and an arch on
  a railed platform (Kontext, c9). They count as accepted and not clean.

**Counts.** Of 16 paintings for each arm, with today's cutout:

| Arm | Accepted | Rejected | Clean | Faulty or not traced | Painting time, median |
| --- | --- | --- | --- | --- | --- |
| Today | 8 | 8 | 0 | 8 | 20.0 s |
| Style | 11 | 5 | 3 | 8 | 14.4 s |
| Style with room | 11 | 5 | 2 | 9 | 19.8 s |
| Kontext | 8 | 8 | 1 | 7 | 29.7 s |

Every rejection was "Generated frame has no measurable four-sided opening".
Times include loading a model whenever the workflow changed, which is why
Today's median is above Style's. The ranges were 9 to 49 s for Today, 9 to 35 s
for Style, 13 to 25 s for Style with room and 17 to 104 s for Kontext.

| By eye, of 16 | Today | Style | Style with room | Kontext |
| --- | --- | --- | --- | --- |
| Four rails | 14 | 13 | 12 | 13 |
| An edge cut off by the picture | 9 | 11 | 5 | 2 |
| Scenery or shading brought in | 9 | 11 | 9 | 15 |
| Changed opening | 6 | 8 | 7 | 13 |

- "Four rails" counts a painting with a solid side all the way round its
  opening. That includes a frame that fills the picture, a different frame
  from the concept's, and a stage or an added rail as the bottom side. It
  leaves out curtains with no bottom, a lattice, and a tray edge, sand strip
  or railing standing in for a rail. All 36 traced frames are among them.
- "Changed opening" counts an opening that isn't plain backdrop or differs
  from the concept's: a panel or wall painted inside it, a wash or stain round
  its border, the concept's scenery or panel kept in it, or a narrower or
  smaller opening. For the written arms it was a painted panel or wall in all
  but three paintings, which had a wash or a stain. For Kontext it was kept
  scenery or a kept panel in 11, a shaded panel in one and a narrower opening
  in one.
- The written arms mostly brought in soft shadows. On c3, Style painted a
  watercolor wash on both sides of every rail. On c12, all six written
  paintings are stage curtains with a floor and no bottom rail, and all were
  rejected. On c6, both Style with room paintings are lattices that run off
  the picture.
- Kontext kept the concept's scenery inside the opening on c3, c5, c6 and c7,
  and all eight of those paintings were rejected. On c4 it kept the black
  panel, a glass rim and a green fringe. On c5 and c6 its second seed
  repainted a different frame. It added ground shadows on c2 and c12. On c9 it
  added a bottom rail on legs above a strip of landscape once, and a railing
  on a platform the other time.
- The cutout's faults on accepted frames were mostly cast shadows kept under
  and beside rails, rail corners and knots cleared, an arch squared off by the
  rectangular opening, and rails cut at the region's edge.

**Safe arms.** An arm is safe when, of 16, it has at most two fewer clean
frames than Today and at most two more rejected. Today has none clean and 8
rejected, so Style, Style with room and Kontext are all safe. The rule catches
only a large drop, and with no clean Today frame the clean half of it can't
fail here.

**Limits.**

- The traces were made once, by one marker, with helpers instead of Slice 1's
  point-by-point tracing. Soft watercolor and ink edges are ambiguous by
  several pixels, and shaded gaps on the thorn frames may still be marked as
  rail, so some of their faults may be trace error. All six thorn frames have
  faults on three or four sides either way.
- An independent checker saw eight of the traces under neutral names and
  made their own enlargements. Three agree with their paintings, three have
  minor errors and two have serious ones. The serious ones were a cast shadow
  traced as rail out to the picture's edge on two sides, and a shadow band
  under a top rail traced as rail with two stud highlights left out. The
  minor ones were small gaps between branch and rail left as rail, 5 to 10 px
  of ground glow under a stage, and a 4 px groove marked as opening, with about
  3 px of drop shadow along the bottom edge of that same frame. All but the
  small gaps and that 3 px of shadow were corrected and those frames scored
  again. No verdict
  changed: both serious errors were on frames already faulty, and the one
  clean frame among the five stayed clean. The other 28 traces weren't checked
  this way and a similar share probably has errors, so one frame's verdict is
  weaker here than in the frame cutout comparison.
- Sixteen paintings an arm, from eight concepts, can show only large
  differences.

**Sheet.** Sixteen set images and one local page hold every set: the concept,
then the four frames lettered in an order shuffled from the freeze hashes, at
their own size in that concept's empty background with reels. Accepted frames
are cut with today's cutout and rejected paintings are shown uncut and marked.
The page was opened from disk in Chromium at 1440 px and 390 px wide. All 16
sets and their pictures loaded, a pick and a note survived a reload, the copy
text was right, the enlarged view opened, and no arm name, seed or verdict was
on the page. The key is a separate file. The paintings, sheet and key stay
private.

### Prop request comparison · 25 December 2026

[Slice 8 of the generation fidelity plan](../plans/generation-fidelity.md#slice-8-compare-props-painted-from-the-concept)
painted props two ways and finished both the same way. The app didn't change.
Today's method paints from the app's written request with the current
`flux-artwork` version (the v2 graph). Kontext (`flux-kontext/v1`) gets the
concept crop and the plan's wording. Both go through `apps/scenaria/tools/trial-requests.ts`
at a long side of 768 px, then the app's cutout, silhouette check, support and
lighting, and the build's layer check. `apps/scenaria/tools/trial-props.ts` builds the two
requests and `apps/scenaria/tests/prop-scoring.ts` holds the limits. These are engineering
results, not artist acceptance, and they recommend nothing. The owner's
verdict on the sheet is the decision.

**Calibration.** On the layer-quality trial's 24 saved cutouts, scaled to their
scene crops, the three chests painted from the concept failed (marked leftover
squares of 15, 16 and 15 px, bottom-edge runs of 92, 55 and 77 px) and the
other 21 passed with 0 and 0. No limit was corrected. One marker judged these.

**Tuning.** Sixteen Kontext runs on the trial's Temple and dark cove. With the
plan's wording 4 of 8 props were faulty: two chests sat 7.4% and 7.1% of the
crop's height off the ground line, one sphinx gained a pedestal and the other
lost its stone color. The one revision added "in the same place and at the
same size, with the same shape". It left the same four faulty, so by the rule
fixed before it ran it was not adopted. The plan's wording was scored.

**Inputs.** Four concepts written for this test, each generated with
`flux-concept/v1` at 1152 × 672 px. The first of six fixed seeds fitted every
time, so none was passed over. Each has one background from the app's scenery
request, shared by both methods. The concept texts stay with the private
evidence.

| Concept | Seed | Style | Left prop | Right prop |
| --- | --- | --- | --- | --- |
| Village | 8001 | Watercolor, no props named | Thatched cottage, planting in front | Thatched cottage, planting in front |
| Crypt | 8101 | Dark oil paint | Stone sarcophagus, cut off by the picture | Iron candelabra |
| Candy kingdom | 8201 | Paper cut | Lollipop in a cupcake | Glass jar of jellybeans |
| Garden | 8301 | Japanese print | Stone lantern, foot hidden | Bonsai in a blue pot, cut off by the border |

The two methods were not asked for the same thing. Kontext's request names
the object by the phrase the app reads from the prompt for that side. The
village prompt names no props, so there Kontext was asked for "the main
foreground object", and only Kontext's two cut-off props got the completion
sentence. Today's request is the app's own and never sees the concept. With
no prop named it asks for the app's default objects: a freestanding
ornamental object on the left and a lidded vessel on the right.
Crops are 116 × 220 to 363 × 460 px. Two seeds per prop and method: 32
paintings, each painted once, none retried or dropped. With 4 concepts, 4
backgrounds and 16 tuning runs that is the plan's 56. The requests, seeds,
crops, openings, ground lines, lists of parts, marking rules and scoring code
were hashed before the first background, and the paintings before marking.

**Manual steps.**

- Each crop, opening and ground line was set by hand from the concept picture.
  The village frame has no bottom rail and the garden's frame is a border
  round the whole picture, so both openings were placed by hand.
- The visible parts of each object were listed by hand.
- Two markers drew leftover boxes and judged the design by eye on shuffled,
  unnamed files: the slice's owner and a second marker who saw only the rules
  and the files. A fault either saw counts.

**Results.** Both checks accepted all 32 props. Scored once; no mark or file
changed after the first score.

| Row | Today (16) | Kontext (16) |
| --- | --- | --- |
| Rejected by the app's checks | 0 | 0 |
| Leftover holding an 8 by 8 square | 0 | 4 |
| Edge run over 8 px | 0 | 2 |
| Another object, or a part lacking or gained | 16, reported only | 3 |
| Contact over 5% off the ground line | 4, reported only | 0 |
| Passes | 16 | 9 |

| Concept | Kontext passes of 4 | Faults |
| --- | --- | --- |
| Village | 0 | Both cottages kept the tree or bushes in front (squares of 43 to 48 px and 11 to 12 px); the right one also shows one chimney of two |
| Crypt | 3 | Candelabra, second seed: the candles lost their flames |
| Candy kingdom | 4 | None |
| Garden | 2 | Bonsai, both seeds: runs of 10 and 25 px on the edge where the border cuts it off |

Kontext does not qualify under the plan's rule. It has 9 passes where 12 are
needed, none in the village where two are needed, and 6 failures on the first
three rows against Today's 0, where at most two more are allowed.

- **Today's design row.** Every one of its props was a different design from
  the concept's object. That is expected, not a fault of the painting: Today
  never sees the concept, so it can only match the words of the request. Four
  were another object altogether, all in the village, where its request named
  the app's default ornament and vessel and not a cottage. They came back as a
  glass ornament, two painted jars and a miniature village. The row is
  reported and does not fail Today, and it says nothing about how a named
  cottage would have come out.
- **Markers.** On Kontext's 16 props they agreed on every row. They disagreed
  on 2 of 32 props, both Today's lantern, on a row that is only reported. The
  second marker counted a changed shape as a lacking part and the first did
  not.
- **Contact.** Kontext's props that were not cut off sat 0.6% to 3.6% off the
  ground line. Its cut-off props, which the row excuses, sat 5.7% to 9.8% off.
- **Pale halo.** The share of the outline at least 40 levels lighter than both
  sides was 0.2% to 18.5% for Today and 0% to 58.7% for Kontext. Three Kontext
  props reached 40% or more, all in the crypt.
- **Clipped glow.** The warning fired on all 32 props, so it separates
  nothing here.
- **Second seed.** No fault on a Kontext prop's first seed was cleared by its
  second. Three props failed on both and the candelabra failed only on the
  second.

**Hide and move.** Each background and its two props were assembled as a scene
with the app's own code, 16 scenes in all, with the reels hidden and a
placeholder frame. Hiding a prop changed no pixel outside its box and gave the
same picture as a scene built without it, with finished background on every
pixel where it stood, for 32 of 32. Moving one gave the same picture as a
scene with the prop placed there, for 32 of 32. One count first came out
wrong: for the crypt's left prop painted Today's way, first seed, 39 pixels
that differed between the hidden and the moved scene were counted as outside
the moved box. The cause is the check, not the app. The move amount came out
as 48.000000000000014 px, the check built the moved box from that unrounded
number, and so it left out the box's first column. All 39 pixels are in that
column. With the box at whole pixels the count is 0.

**Sheet.** Sixteen sets, one per object and seed, each showing the concept
crop and both props enlarged and in the scene under shuffled letters. No prop
was rejected, so none appears uncut.

### Layer split comparison · 26 December 2026

[Slice 5 of the layers plan](../plans/concept-layers.md#slice-5-compare-ways-to-split-the-concept)
split the same concepts three ways and compared them with today's Build Scene.
The app didn't change. `apps/scenaria/tools/trial-layers.ts` runs all four and
`apps/scenaria/tests/layer-scoring.ts` counts them. Its drawing, split and reel area check
are the repository's shared functions. These are engineering results, not artist
acceptance, and they recommend nothing. The owner's pick on the private sheet
is the decision.

- **Today** is Build Scene as it is, with the app's own requests, cutouts,
  checks and automatic retries. Its props count as its foreground.
- **Staged** takes the objects off the concept with one Kontext edit each,
  paints the reel area in a key color with another, and takes the frame off
  with a last one.
- **Model** gets the background and the see-through layers from
  Qwen-Image-Layered in one step, at 768 × 448 px with three layers, then
  makes the key-color edit.
- **Mix** is Model, plus one Kontext edit that removes a frame the model left
  in the background. Where the model separated the frame, the two screens are
  the same picture.

**Try-outs.** The runner was fixed on concepts seen before: the exploration's
eight and the ones Slice 4 trusted. The fixes match a fill's color to the
concept beside it, close gaps in a frame's cover, keep the sliver between a
frame and its opening with the frame, and place the grid inside an uneven reel
area. One more edit, for things that hang over a frame, was tried on three
scenes. It lifted the leaves off one, did nothing on the second and took the
snow off the third's frame, so it was not adopted. Then the texts, seeds,
wording, layer rule, runner, limits, marking rules and scorer were hashed, and
none changed afterwards.

**Inputs.** Fifteen concepts written in ordinary words for this test, each
painted once with `flux-concept/v1` at 1152 × 672 px. None was dropped or
painted again. The first fourteen all came out with a frame, also the one whose
text asked for none, so the fifteenth was painted without the app's frame
sentence, as the plan allows. The texts stay with the private evidence.

| Kind asked for by the plan | Concepts |
| --- | --- |
| Frame that is part of the scenery | Theater, Ski lodge |
| No bottom rail | Station, Savanna |
| Dark panel on a dark wall | Library |
| Leaves or objects over the rails | Station, Witch |
| No frame | Sunflowers |

Each method ran each concept with seeds 7101 and 7102: 30 runs a method. The
candidates got one try. Nobody named a layer, moved a grid or repaired a
picture. A lost connection would have resumed the same job, and none was lost.

**Marking.** Two markers judged 77 different screens on shuffled, unnamed
files, with only the written rules. They were automated reviewers, a fresh one
for each group of at most nine screens, and not artists. They agreed on 422 of
446 answers. A fault either saw counts.

**Results.** Scored once; no mark or file changed after the first score.

| Row | Today | Staged | Model | Mix |
| --- | --- | --- | --- | --- |
| Runs | 30 | 30 | 30 | 30 |
| Stopped without a screen | 4 | 0 | 0 | 0 |
| Refused the concept without a frame, of 2 | no such check | 2 | 2 | 2 |
| Refused a concept with a frame, of 28 | no such check | 8 | 7 | 7 |
| Screens | 26 | 20 | 21 | 21 |
| Fault: reels | 24 | 5 | 7 | 7 |
| Fault: frame behind the foreground | 7 | 5 | 9 | 10 |
| Fault: foreground hidden | 25 | 10 | 16 | 17 |
| Fault: reels hidden, where the frame separated | 3 of 26 | 12 of 17 | 6 of 8 | 11 of 18 |
| Fault: the three layers | 8 | 12 | 14 | 15 |
| Fault: drift | 26 | 19 | 8 | 14 |
| Screens with no fault in any row | 0 | 0 | 0 | 0 |
| Frame kept in the background, no fault | 0 | 3 | 13 | 3 |
| Pixels off the concept at rest that no soft edge explains | not applicable | 0 | 0 | 0 |
| Pixels more than 10 levels off the concept at rest, middle (range) | 97.5% (82.9 to 99.1%) | 0.03% (0.01 to 0.87%) | 0.16% (0.03 to 0.76%) | 0.16% (0.03 to 1.00%) |

Rows with a fault on each seed, of the six that were marked:

| Concept | Today | Staged | Model | Mix |
| --- | --- | --- | --- | --- |
| Theater | 4, 3 | 3 (kept), 3 (kept) | 2 (kept), refused | 2 (kept), refused |
| Bamboo | 4, 4 | refused, refused | 5, 6 | 5, 6 |
| Library | 5, 4 | 3, 3 | 1, 2 (kept) | 1, 4 |
| Station | stopped, stopped | refused, refused | refused, refused | refused, refused |
| Savanna | 4, 3 | 2, 2 | 4 (kept), 3 (kept) | 4, 3 |
| Bakery | stopped, stopped | 4, 2 | 2 (kept), 3 | 5, 3 |
| Rooftop | 5, 5 | refused, refused | refused, refused | refused, refused |
| Dragon cave | 4, 2 | 5, 4 | 3 (kept), 4 (kept) | 5, 4 |
| Balloons | 3, 3 | 3, 3 | 1, 2 | 1, 2 |
| Red planet | 3, 3 | 1, 1 | 1 (kept), 3 | 2, 3 |
| Ski lodge | 3, 3 | refused, refused | refused, refused | refused, refused |
| Witch | 3, 3 | 6, 5 | 5 (kept), 4 | 5 (kept), 4 |
| Diner | 3, 3 | 1 (kept), 2 | 2 (kept), 1 (kept) | 2 (kept), 3 |
| Lighthouse | 5, 4 | 5, 5 | 4 (kept), 2 (kept) | 5, 5 |
| Sunflowers | 4, 3 | refused, refused | refused, refused | refused, refused |

"Kept" means the frame stayed in the background, so the reels-hidden row
wasn't asked. That makes Model's number of rows with a fault look smaller
beside the others.

- **At rest.** All 62 candidate screens show the concept's own scenery, frame
  and objects, with at most 1.0% of the pixels more than 10 levels off it.
  Their faults show when a layer is hidden or moved, or at the reels. Today's
  screens are new paintings: other scenery, another frame, other objects. On
  the 26 of them, 82.9 to 99.1% of the pixels are more than 10 levels off the
  concept. That number is only recorded, and no row counts it. It comes from
  the saved pictures, outside the reel area. The same count on the saved
  candidate screens gives the runner's own numbers.
- **Today.** The scenery row counts an item that isn't where the concept has
  it, so a repainted background can hardly pass, and it says little about the
  painting itself. The reels row failed on ragged or cut inner rails and on
  symbols that stop short of a slanted rail. The drift row failed on a glow
  around the props. Both builds of Station and of Bakery stopped at a frame
  with no measurable opening, after three tries. Nineteen frames were rejected
  in all.
- **Today's wording.** The app's reader found no frame wording in six of the
  fifteen texts, four of which describe a frame. Those builds sent the bare
  frame request, and with the same two seeds they got the same two frames. An
  artist can type a name for the frame before building. This test had no
  manual step, so nobody did.
- **Staged.** The most common faults are halos or scraps of old scenery that
  move with an object, pieces of the frame left in the background, and slivers
  of the frame that came off with an object. In Dragon cave and Witch it
  painted something new where the objects stood: heaps of coins and whole
  pumpkins. In Bakery and Diner it painted a landscape where the frame's panel
  was. In Bamboo the edits that removed the objects also removed the frame, so
  both runs were refused.
- **Model and Mix.** The most common faults are a shadow, a blurred fill or
  the object itself left where it stood, and an object that is missing from
  the foreground because it stayed in the background or came with the frame's
  layer. Model kept the frame in the background on 13 of 21 screens. The extra
  edit separated 10 of those, and brought faults behind the reels and at moved
  edges with it.
- **Refusals.** Station, Rooftop and Ski lodge were refused by all three on
  both seeds. The openings in Station and Rooftop were found cleanly, at 31%
  and 33 to 34% of the picture's width, under Slice 4's limit of 35%. Ski
  lodge is a window in three parts, and only the middle one was found or the
  parts counted as split. Theater was refused once by Model and Mix, because
  the left side of the painted area didn't follow an edge in the concept.
- **Savanna.** With no bottom rail, the symbols end at a straight line in the
  grass on every candidate screen, and the markers called that a fault.
- **The app's proposed grid** would have fitted the reel area on 10 of
  Staged's 20 screens and 12 of 21 for each of the others. The runner's
  placement fitted on all of them.

**Trade-offs.** Times are the seconds the card worked on one run, with today's
retries, on an RTX 4070 Ti with 12 GB. They leave out waiting for a turn and
the drawing. Peak memory wasn't measured.

| | Today | Staged | Model | Mix |
| --- | --- | --- | --- | --- |
| Seconds for a screen, middle (range) | 86 (69 to 168) | 113 (107 to 124) | 124 (119 to 136) | 149 (120 to 162) |
| Steps on the card, without retries | 4 | 4 | 2 | 2 or 3 |
| Needs besides the FLUX.1 dev checkpoint, 17.2 GB | Nothing | Kontext, 11.9 GB | Kontext, 11.9 GB, and three files for the layer-splitting model, 30.2 GB | The same as Model |
| License of what it adds | None | FLUX.1 dev non-commercial family | The same, and Apache 2.0 | The same as Model |

One split by the layer-splitting model took 93 to 104 s and one Kontext edit 25
to 36 s. Neither the layer-splitting model nor the FLUX.1 checkpoint fits on
the card whole. All three candidates need Kontext for the key-color edit, and
Kontext is outside the hosted app today.

**Limits.** Fifteen concepts from one image model and one machine. The two
seeds repeat the split, not the concept. The symbols are the app's placeholders,
and some are hard to see on a pale panel in every method. The markers may share
habits that a person wouldn't. The branch merged newer drawing code after the
hashes were taken; on four concepts it gave the same 330 pictures and results
byte for byte.

**Two faults in the runner.** A review found them after the scoring. The counts
above include them, and the code stays as it ran, with a comment at each place.
They matter where the foreground is hidden or moved, or the frame is hidden.

- **Staged and Mix:** the edit that takes the frame off replaced the whole
  background, not only the part behind the frame. Where an object had stood
  outside the frame, its own fill was lost and the last edit's repainting
  showed.
- **Model and Mix:** the runner gives the frame the thin strip between the
  frame and the reel area. Under a foreground object the frame's layer has no
  color there, so the strip came out black.

To measure them, a corrected copy drew all 62 candidate screens again from the
saved jobs. These are the pixels that change by more than 16 levels:

| | Staged | Model | Mix |
| --- | --- | --- | --- |
| Screens that change with the foreground hidden or in the drift view | 17 of 20 | 2 of 21 | 12 of 21 |
| Most on one screen, foreground hidden | 6.4% | 0.02% | 0.9% |
| Most on one screen, drift view | 0.7% | 0.01% | 0.3% |

Only Dragon cave and Lighthouse on Staged change by more than 1%, on both
seeds. The second fault shows only in Balloons, on at most 136 pixels.

The markers gave the candidates 108 faults for the frame behind the foreground,
the hidden foreground and drift. The correction plainly removes four of them,
all Staged's on Lighthouse: the frame behind the foreground and the hidden
foreground, on both seeds. Torn patches of sea lay over the frame's corner and
the table there. No drift fault goes away, and none of Model's or Mix's. So the
first fault makes Staged look somewhat worse in those two rows.

It also hides leftovers of the frame, which makes the reels-hidden row look
better. On Dragon cave with seed 7102, Staged and Mix have no fault in that row.
The corrected screens show a short stub of the frame's posts there, on both
sides for Staged and on the right for Mix. A person would have to judge it. On
Lighthouse more of the frame stays in Staged's background, where that row
already has a fault. Nobody marked the corrected screens.

**Sheet.** All fifteen concepts, each beside the four methods' screens under
letters shuffled for each concept, with both seeds, spinning and with layers
hidden. Refused and stopped runs are shown as such, and so is every scene that
kept its frame in the background.

#### Assembly follow-up · 26 December 2026

A visual audit with the reels hidden found frame remnants or a frame-shaped
replacement on 11 of 18 Combined screens and 6 of 8 One pass screens with a
separated frame, both before and after the assembly fixes. In Combined, five
screens had missing coverage or remnants at the reel mask edge. On the other
six, the main defect was already in the raw fill, split evenly between the
frame-removal edit and the layer-splitting model. One pass had three of each:
coverage or mask-edge faults and faults in the raw model fill. Every counted
fault was visible in the saved baseline.

Widening the outline reduced some of the largest rail scraps but changed
assembled pixels at rest. Growing only outside the reel mask preserved the
picture at rest, but could move scenery with the frame. Bridging short gaps
also preserved the picture at rest and still introduced visible seams when
layers moved. The audit added no further widening to the edit outlines. It
used only the saved jobs and precedes the blind matched check.

#### Blind matched assembly check · 26 December 2026

The extraction-only assembly and the frozen Slice 7a assembly drew the same
saved jobs with the same grids and reel masks. The 62 Slice 5 screens produced
434 baseline view PNGs identical to the saved pictures. The 18 new Slice 7
screens used the masks saved during the 30% width trial. Of the 80 pairs, 29
were byte-identical across all views and were marked once per reviewer.
Each of the two independently shuffled sets contained 131 screens.

Counts are screens marked with a fault by either reviewer, shown as old →
frozen. In the hidden reels column, the denominator is separated frames.

| Saved set and method | Screens | Reels | Frame behind foreground | Foreground hidden | Reels hidden | Layers | Drift |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Slice 5, Step by step | 20 | 12 → 5 | 12 → 11 | 19 → 14 | 15 → 15 of 17 | 11 → 13 | 20 → 20 |
| Slice 5, One pass | 21 | 10 → 8 | 12 → 12 | 21 → 21 | 8 → 8 of 8 | 15 → 14 | 21 → 20 |
| Slice 5, Combined | 21 | 11 → 11 | 13 → 12 | 21 → 21 | 18 → 17 of 18 | 14 → 14 | 20 → 20 |
| Slice 7, Step by step | 8 | 4 → 6 | 2 → 2 | 5 → 5 | 6 → 6 of 7 | 4 → 5 | 8 → 8 |
| Slice 7, One pass | 5 | 2 → 2 | 0 → 1 | 5 → 5 | 4 → 4 of 4 | 5 → 5 | 5 → 5 |
| Slice 7, Combined | 5 | 3 → 3 | 0 → 1 | 5 → 5 | 4 → 4 of 5 | 5 → 5 | 4 → 4 |

The visual gate failed. After excluding 52 rectangles whose pixels were
identical, reviewers had 42 unmatched marks in changed regions of 19 screens
in the reels, frame behind foreground, or foreground-hidden rows. Thirteen of
those screens were from Slice 5 and six were from Slice 7. The changed regions
include rail and tabletop seams, rough joins behind removed objects, and
visible borders at the reel opening. Some crops already show imperfections
in the baseline. The unchanged-pixel exclusion was applied only to marks
whose entire marked region matched exactly.

Halos stayed at 55 screens overall (44 → 42 on Slice 5, 11 → 13 on Slice 7).
Frame remnants fell from 50 to 49 (40 → 40 on Slice 5, 10 → 9 on Slice 7).
All 80 screens passed measured reel coverage at rest and half-cell spin with
zero at-rest compositor faults. All 65 frame separations were retained and
every paired run yielded a screen. The per-screen marks, crop comparisons and
excluded regions are retained with the private evidence.

After marking, a reviewer who knew which side was which compared all 42
marked regions as old and new crops. Each old crop showed the same fault or a
larger one. This comparison does not replace the blind result. Counting the
other way with the same row, view, kind, overlap and changed-pixel rules left
96 unmatched old marks on 30 screens. The gate also required fewer halos,
and halos stayed at 55 screens. After seeing the comparison, the owner chose
to keep the fixes on 26 December 2026.

### Cleaner layers for Combined · 26 December 2026

[Slice 8b](../plans/concept-layers.md#slice-8b-keep-copies-and-leftovers-out-of-the-layers)
leaves copies out of the Foreground and takes off the named objects that the split
left behind. The splits saved by Slices 5 and 7, and three splits of the owner's
scene, were put together with the old and the new steps, at the same seed. The new
removals and what follows them ran on the 12 GB card. The pictures stay private.

| Saved set | Splits | Screens, before → after | Changed | Named objects whole and only in the Foreground |
| --- | ---: | ---: | ---: | ---: |
| Slice 5 | 30 | 21 → 21 | 18 | 24 → 39 of 42 |
| Slice 7 | 12 | 5 → 5 | 5 | 4 → 10 of 10 |
| The owner's scene | 3 | 3 → 3 | 3 | 1 → 6 of 6 |

- No screen has a fault at rest, and all pass the reel rule at rest and mid-spin.
- By eye, no copy is left and no real piece was dropped. The limit was set on
  Slice 5 alone. There a copy leaves at least 96% of its place unchanged and a real
  piece at most 61%. The largest share of a real piece in Slice 7 is 66%.
- A removal gets the concept itself. With the picture without the foreground, one
  removal painted a new candlestick where the split already had part of the old one.
- Blurring hides thin and faint pieces, so where a piece looks the same, its color is
  compared too. On average the large copies are within 5 levels, and the thinnest real
  piece is 18 off. A wire that is lighter in one half and darker in the other would
  average out, so the differences are also added without their signs. A copy is up to
  21 levels off that way, because its texture is painted again. The limit is 24.
- A hole in an object stays open where symbols can show through it. In a nest of twigs
  on two Slice 5 screens, symbols now show between the twigs. Such holes were at most
  6 levels off between the concept and the edit, and a dark part of a chest was 13.
- Scenery inside the opening moved to the background on 4 screens: far hills, far
  animals on two, and two loose sparks. Nothing that hangs over the frame moved.
- On three screens an object covered the frame's outer edge. The Frame now has that
  edge.
- On one Slice 7 scene no reel area was found once its objects were off, but one was
  found before that. So Combined then asks once more with the earlier picture.
- Asking with the earlier picture first loses no screen either. But where an object
  hangs over the opening, a gap stays in the reels behind it, up to 1.4% of the
  picture.
- **The frame's shadow** still moves with the frame. On 14 saved frame removals, a
  strict rule for a darker surface with the same texture found almost none of it.
  A looser one took part of the frame on two screens and still left most of it.

Three scenes were then built in the app with Combined, from concepts seen before.
The splits have new seeds, so not every difference comes from this change.

| Scene | Concept | Build | Off at rest | Faults at rest |
| --- | ---: | ---: | ---: | ---: |
| The owner's scene | 25 s | 222 s | 0.82% | 0 |
| Scene with ivy over the rails | 36 s | 272 s | 1.02% | 0 |
| Scene with branches over the corners | 37 s | 245 s | 0.28% | 0 |

- All pass the reel rule at rest and mid-spin, and no stage was tried again.
- Of the 6 named objects, none is there twice, and all stand in the Foreground. A small
  part of one object stays in the background on each scene.
- The steps changed a little after this run. Its saved model pictures were put together
  again with the final steps, and all three scenes stayed exactly the same.

What stays:

- Something else on an object's side, such as a pillar or steam, counts as the
  object. The object then stays in the background, on 2 of the Slice 5 screens.
- An object that the split redrew by half is still there twice when it moves, on
  one Slice 7 screen, as before.
- An object that an edit took off can carry some of the ground or a thin light edge.
  On one Slice 5 screen a carved ornament of the frame goes with the object, and on
  another the lit wood behind a glowing one. The edit really changed both.
- Behind the frame's covered edge, the background has a smooth patch without detail.
  It shows only when the frame is hidden or moves.
- Along that edge, a light line shows when the Foreground is hidden. Painting the
  edit's own soft edge there removed it, but left an outline of the frame in the
  background.
- The frame's own edit can leave part of the frame in the background, or give the
  Frame some of the ground. The size of the cover doesn't show this. On the scene
  where it came out worst, two splits were tried with four seeds each. Before, the
  left rail was whole in 3 of 8 and no frame was found in 2. After, a frame was found
  in all 6 that still fit the final steps, but its left rail was broken in each.
  At rest, faint thin lines show along the pieces, on 0.95% of the picture.
- On one more screen the frame's edit leaves a light band in the background behind
  the upper rail, and on another a dark strip of ground joins the Frame.

### Split builds in the app · 26 December 2026

The first builds with [Slice 8](../plans/concept-layers.md#slice-8-build-scenes-from-the-concept),
on the 12 GB card, using only the app's own screens and new concepts. A concept
took 22 to 48 seconds and a finished build 162 to 273 seconds. The pictures stay
private.

Five scenes were built and opened in the editor. "Off at rest" is the share of
the picture's pixels more than 10 levels from the concept.

| Scene | Way to split | Layers besides the reels | Off at rest | Faults |
| --- | --- | --- | --- | --- |
| 1 | Combined | Background, frame, foreground | 0.13% | 0 |
| 2 | Combined | Background, frame, foreground | 0.85% | 0 |
| 3 | Combined | Background, frame, foreground | 0.37% | 0 |
| 4 | One pass | Background, foreground | 0.06% | 0 |
| 5 | Step by step | Background, panel, frame, foreground | 0.013% | 0 |

- Every pixel that is off is of the known kind, where a layer's color would have
  to leave the range a picture can hold.
- All five pass the grid rule at rest and mid-spin, and no grid needed fitting.
- By eye, the reel mask follows the frame's inner edge in all five, and the frame
  stays whole at rest and mid-spin. Objects cover the rails in scenes 1, 2, 3 and 5.
- Splitting each saved picture again gave the same layers.
- Scene 4 kept its frame in the background, with the flag that says so.

Hiding or moving the Foreground shows what the models painted behind it:

| Scene | Left behind the Foreground |
| --- | --- |
| 1 | Leaves over the rails stay on the frame |
| 2 | A second copy of one object, and a smudge |
| 3 | A second copy of one object. The frame's lower right corner is missing where another object covered it |
| 4 | A smudge |
| 5 | Nothing. The covered corner of the frame is complete |

Four builds stopped at "Finding the reel area" and made no scene. In three, one
with each way to split, the area found was too small: their openings were narrow.
In the fourth, Combined added its own frame around a concept that already had
one. "Try another way to split" then built that concept with Step by step, which
is scene 5. A ninth concept was never built, because its opening was also narrow.

### A scene split again · 26 December 2026

Private run on the installed models, using only the app's own screens. One of
the scenes above, whose leaves and vines hang over the frame, was split four more
times and each split was applied. Differences are from the concept at rest,
outside the reel area.

| Split | Time | Pixels off by more than 10 | Frame |
| --- | --- | --- | --- |
| Combined, the first build | | 0.13% | Its own layer |
| Combined | 208 s | 0.12% | Its own layer |
| One pass | 149 s | 0.09% | Stays in the background, and Chat says so |
| Step by step | 138 s | 0.05% | Its own layer |
| Combined | 192 s | 0.12% | Its own layer |

None has a compositor fault, and all pass the reel rule at rest and mid-spin. By
eye, only the frame's inner edge cuts the symbols, the frame stays whole and
nothing is missing behind the leaves. Bringing back the first split gave exactly
the first picture.

### Engineering delivery and remaining acceptance

The engineering delivery covers the packaged worker, deterministic browser
journeys, pixel comparisons, recovery checks and private artist checklist.
The live Scenerra rehearsals demonstrated saved editing and the Beach frame
extraction retry. The Temple disk and Beach leaf direction missed their
requested appearance, and the later material and pattern requests also
missed. The 24 December rehearsals fixed the default-name builds and the
copied background props, and material requests now work through Structure
Control. Carry the remaining misses into the next generation fidelity iteration.
Both artist journeys remain open until they produce acceptable artwork with
the required isolation and the owner verifies them through Scenerra.

## How Build Scene works today

This records what a member does and sees from an approved concept to the first
editable scene, and every repair the editor offers, when Build Scene paints each
layer from words. The hosted app still builds this way. In the local app,
[layers from the concept](../plans/concept-layers.md) replaced it for new concepts,
and [the last section](#what-a-split-scene-keeps) classifies each name below as
kept, changed or dropped there. The words in quotes are the app's own. Everything here ran with the deterministic provider,
so it says nothing about art quality.

Proof names a test by file and by the start of its title. `build-scene 1`
to `5` are the five journeys, in order, in
[`build-scene.spec.ts`](../../apps/scenaria/tests/browser/build-scene.spec.ts). Some proofs use
a synthetic HTTP double or a seeded flag in place of a build.

### Concept review

| Name | What the member sees | Proof |
| --- | --- | --- |
| `review-proposed-layers` | Five layers, front to back: "Left subject", "Right subject", "Reel frame", "Runtime reels", "Background". Their regions are fixed shares of the picture, and the opening is a 5 × 3 grid. | `build-scene 1` |
| `review-check-positions` | "Check the proposed opening and subject positions before building." | `build-scene 1` |
| `review-adjust-regions` | "Edit", then drag a region or its corner, use arrow keys or type "X", "Y", "Width" and "Height". "Done" ends it. No layer can be added or deleted. | `concept.spec`: "corrects an opening and a subject"; `build-scene 1` |
| `review-layer-names` | "Element name", with "Keep the default or guide the prop with a name like “Red enamel kettle”." and the like for the frame and background. The names guide the painting. | `journeys.spec`: "all four descriptive artwork names"; `build-scene 1` |
| `review-group-and-order` | "Group selected", "Ungroup", "Move up", "Move down". "Choose adjacent elements at the same level to preserve layer order." | `concept.spec`: "only confirmation approves"; `build-scene 1` |
| `review-reel-grid` | "Columns" and "Rows" under "Reel grid". | `concept.spec`: "typing dimensions" |
| `review-invalid-plan` | "Keep the entire reel opening inside the frame. Adjust the opening or the frame region." or "Check names, required roles and source bounds. Use a valid grid with room for each cell." "Build Scene" is disabled. | `concept.spec`: "pending invalid dimensions", "a misplaced opening" |
| `review-rail-room` | "Leave room for frame rails on all four sides of the reel opening." | `home.spec`: "new builds require room for the frame rails" |
| `review-exact-grid` | "Exact grid" draws the symbols in the opening. "Original" removes them. | `home.spec`: "alternatives retain the prompt" |
| `review-zoom` | "−" and "+" zoom the concept from 50% to 300%. The percentage between them goes back to 100%. | `build-scene 1`; `concept.spec`: "corrects an opening and a subject" |
| `review-variations` | "Explore variations" and "Send variation" make more concepts. "Compare" shows two of them with a divider. | `build-scene 1`; `home.spec`: "lost variation reply"; `concept.spec`: "compares directions" |
| `review-confirm` | Only "Build Scene" opens "Build scene from Concept 1?", with the size, the grid, the element count and revision, and "New builds generate the background first, then generate the frame and props as separate layers. The concept sets the visual direction. Final layers may differ." Since Slice 8 it adds "This build paints each layer again from words. Splitting the concept itself works only in the local app for now, because the hosted app isn’t licensed for one of its image models yet." "Cancel" or "Confirm build". | `concept.spec`: "Escape returns focus", "only confirmation approves"; `build-scene 1` |
| `review-prop-overlap` | The dialog adds "The reel opening overlaps the artwork region for …. Visible artwork over the reels can stop the build." | `journeys.spec`: "confirmation warns about named prop crops" |

### Building

| Name | What the member sees | Proof |
| --- | --- | --- |
| `build-from-words` | The background is painted first, then the frame and each prop, each from words. | `journeys.spec`: "two independent concepts"; `build.test`: "a new confirmation dispatches" |
| `build-progress` | "Building scene", "Scene approved", "Build approved" in Chat, the five layer names and the "Approved concept". | `build-scene 2` |
| `build-unavailable` | When building is turned off, confirming shows "Build unavailable · Approval saved. No job started." "Build Scene" stays on. Once building is back, confirming again starts the build. | `home.spec`: "only explicit reconfirmation starts" |
| `build-previews` | "Preview asset 1" and so on appear as each layer is saved. | `build-scene 2`; `home.spec`: "preassembly shows the blocked stage" |
| `build-first-scene` | The editor opens the first scene by itself, without a reload. | `assembly.spec`: "an in-flight build opens" |
| `build-scene-unavailable` | If the finished scene can't be loaded: "Scene unavailable." with "Try again", which loads it again. | `live.spec`: "a stalled decode releases the initial scene" |
| `build-controls` | "Pause", "Resume" and "Cancel job". "Pause" reads "Pausing…" until the layer being painted is saved. Cancelling keeps the saved layers. | `build-scene 4`; `assembly.spec`: "return to a waiting build" |
| `build-interrupted` | "Build interrupted", with "Previous work may still be running. Retrying can run the operation again." "Retry anyway" runs the layer again. "Dismiss" cancels the build. | `build-scene 4`; `home.spec`: "job warnings, explicit retry" |
| `build-chat-requests` | Chat records each request: "Pause requested", "Resume requested", "Cancellation requested", "Retry requested" and "Interruption dismissed". | `build-scene 4` |
| `build-states` | Other headings: "Waiting for ComfyUI", "Build paused", "Build cancelled", "Build blocked" and "Opening scene". | `home.spec`: tests starting "preassembly"; `build-scene 3`, `4` |
| `build-retries` | A rejected layer is painted again. A third rejection of one layer, or a seventh across the build, stops it. A frame with no measurable opening is rejected. | `build.test`: "an ambiguous independent frame", "rejects holes, blocked cells"; `build-scene 3` |
| `build-stopped` | "Build blocked", "Stopped at Frame · Reel frame", "Use Edit plan to review the plan, then confirm a new build." Chat: "Build stopped. Inspect the region and opening, then confirm a corrected plan. Completed previews are saved." | `build-scene 3` |
| `build-edit-plan` | "Edit plan" returns to concept review, and "Build Scene" starts another build. | `build-scene 3`; `home.spec`: "Edit plan reopens a failed build" |
| `build-missing-dependency` | "The saved workflow or a required dependency is unavailable." with "Restore the workflow or dependency, then use Edit plan to review and confirm a new build." | `home.spec`: "preassembly distinguishes a paused build"; `build.test`: "losing a dependency" |
| `build-ready-message` | Chat: "Scene ready for editing. Inspect the new background. Compare the assembly with the approved concept." With flags it adds "Inspect flagged areas on … before refining or retrying." | `build.test`: "a build never flags a smooth"; `build-scene 2` |
| `build-stopped-after-save` | If the build stops after the scene is saved, the scene stays. Chat says "Review incomplete. Keep editing and compare flagged regions." The handler also has "The saved workflow or a required dependency is unavailable. Review stopped. Keep editing and compare flagged regions.", but today's last step uses no workflow, so the worker doesn't send it. If the artist cancels at that point, Chat says only "Cancellation requested", and the build's flags never appear. | `build.test`: "a build that stops after its scene is saved", "cancelling after the scene is saved" |
| `build-once` | A project whose scene was built offers no "Edit plan" or "Build Scene". | `build-scene 2` |

The editor also has a "Build failed" heading with "Edit plan", which
`home.spec` proves with a seeded job in "Edit plan reopens a failed build".
Today's worker doesn't reach it. A build that runs out of retries is blocked.

### The first scene

| Name | What the member sees | Proof |
| --- | --- | --- |
| `scene-layers` | "Layers", front to back: "Left subject" and "Right subject", each with "Artwork", "Glow" and "Shadow", then "Reel frame", "Runtime reels" and "Background". | `build-scene 2` |
| `scene-reels` | At rest, the symbols fill the opening rectangle exactly. "Spin" scrolls them in place until "Stop", and saves nothing. Only the opening cuts them, or a reel mask when the scene has one. No build adds a mask yet. Changed by Slice 2a, which added "Spin" and the mask. | `journeys.spec`: "two independent concepts"; `scene-drawing.test`: "grid cells share edges"; `reels.test`: "existing scenes keep their pictures", "a scene without a reel mask spins"; `reels.spec`: "Spin turns the reels", "the renderer and the worker agree"; `build-scene 2` |
| `scene-select` | "Select a layer or click the canvas to edit. Double-click to go deeper, Ctrl-click for a single layer and Escape to move up." | `scene.spec`: "nested picking" |
| `scene-move-resize` | Drag, or "X", "Y", "Scale X" and "Scale Y". | `scene.spec`: "drag and resize" |
| `scene-hide-order` | "Hide", "Show", "Raise", "Lower". | `live.spec`: "a confirmed concept builds"; `scene.spec`: "drag and resize" |
| `scene-lock` | "Lock", or "Protection": "Unlocked", "Lock layout", "Lock artwork", "Lock all". | `scene.spec`: "nested picking"; `build-scene 2` |
| `scene-undo` | "Undo" and "Redo". | `shape.spec`: "a shape request opens the drawing step"; `scene.spec`: "reconnect replays two independent edits" |
| `scene-solo` | "Solo" shows one layer. | `journeys.spec`: "two independent concepts" |
| `scene-compare-concept` | "Compare concept", then "Done reviewing". | `live.spec`: "a confirmed concept builds" |
| `scene-save-reopen` | "Saving…", "Saved" or "Offline · unsaved". Reopening keeps the scene. | `journeys.spec`: "two independent concepts", "provider outage" |
| `scene-history` | "History": "Snapshot name", "Save snapshot", "Restore scene". | `scene.spec`: "save a grouped snapshot" |
| `scene-artwork-variant` | "Artwork variant" switches a painted layer between its versions. | `journeys.spec`: "two independent concepts" |
| `scene-pivot` | "Pivot X", "Pivot Y", "Reset pivot". | `live.spec`: "a lost Apply reply"; `scene.spec`: "drag and resize" |
| `scene-light` | "Glow" and "Shadow" follow their prop and have "Opacity" and "Color". | `journeys.spec`: "two independent concepts"; `build-scene 2` |
| `scene-tour` | Tours run on a sample scene with props. Since Slice 8, Redesign a prop and Draw a shape change open with "This works on scenes with separate props. Scenes split from a concept don’t have them." Fix a cutout did too until Slice 9. | `tours.spec`; `tours-home.spec` |

### Flags

A flag is a "!" on the layer in "Layers", and a Chat line "Layer · message"
with a "Compare Layer" button.

| Name | Exact words and when they appear | Proof |
| --- | --- | --- |
| `flag-rail-gap` | "The top frame rail may have a gap along the approved opening. Inspect this edge or retry the frame." The side varies. After a build, or a retry that paints the frame from words. A build says this even when the whole rail is absent. | `build.test`: "a build calls an absent rail a gap"; `build-scene 2` |
| `flag-rail-restored` | "Parts of the frame rails were restored automatically. Check all four edges against the concept or retry using Regenerate frame." Only after "Extract again" on the frame, never after a build. | `build.test`: "extracting a frame again restores its rails" |
| `flag-rail-missing` | "The top frame rail may be missing. Compare with the concept or retry using Regenerate frame." The side varies. Only after a retry that doesn't paint the frame from words, such as "Extract again". Never after a build. | `build.test`: "a build calls an absent rail a gap" |
| `flag-glow-clip` | "The crop may clip the glow or shadow." After a build. | `build.test`: "tight lighting is flagged"; `build-scene 2` |
| `flag-tight-crop` | "Tight crop. Inspect the shadow and glow at the edges." After a repair. | `build-scene 2` |
| `flag-smooth-patch` | "Check this unusually smooth rectangle in the background. Compare with the surrounding scenery or Retry element." Only after a background retry, never after a build. | `build.test`: "a build never flags a smooth" |
| `flag-local-fill` | After "Local fill": "Check the scenery here. The entire reel opening was filled to avoid keeping frame details or painted symbols." or "Check the background texture and color here. Local fill may differ from the surrounding scenery." After "Local fill" or "Regenerate entire background": "Check the repaired background texture for seams or repeated details." | `build.test`: "explicit Local fill" (two tests), "a build never flags a smooth" |
| `flag-compare` | Choosing the "!" or "Compare Layer" shows the flagged area beside the concept, "Concept / Scene". For a repair that isn't applied yet, it shows the repair, "Current / Candidate". | `live.spec`: "a hierarchy flag uses", "earlier Chat issues keep", "source corrections and prompted" |
| `flag-stays` | Applying a repair doesn't clear the old flag. The new result can add its own. | `build-scene 2` |

### Repairs on each layer

On a newly built scene, a flag is the only way to "Retry element". "Refine
cutout" and the prompt box are offered on every prop with a mask.

| Layer | Repairs offered |
| --- | --- |
| Background | None. A build never flags it. Retry appears only where a flag already exists. |
| Reel frame | None unless flagged. Then "Retry element". |
| Runtime reels | None. |
| Prop | "Refine cutout" and "Refine Left subject" with "Generate variant". "Retry element" when flagged. |
| Artwork, Glow, Shadow | None. Chat says "Select a prop to refine it.", as it does for every layer that isn't a prop. In a scene with no props it says "This scene has no props to refine." No build makes one yet. Changed by Slice 2. |

| Name | What the member does and sees | Proof |
| --- | --- | --- |
| `repair-retry-prop` | On a flagged prop, "Retry method": "Saved method", "Extract again" or "Regenerate", then "Retry element". Chat: "Element retry requested". On a newly built prop, "Extract again" cuts the prop from its own generated picture, not from the concept. | `build-scene 2`; `build.test`: "current independent artwork keeps"; `live.spec`: "a lock applied while retrying" |
| `repair-retry-frame` | The same on a flagged frame, with "Regenerate frame". On a newly built frame, that paints it from words again, as "Saved method" does. | `build-scene 2`; `build.test`: "a repair of a newly built frame"; `live.spec`: "a missing rail can regenerate the frame" |
| `repair-retry-background` | On a flagged background, "Local fill" or "Regenerate entire background". | `live.spec`: "a plate warning offers"; `build.test`: "explicit Local fill", "a build never flags a smooth" |
| `repair-retry-rejected` | When three attempts return no usable picture, the job shows "Failed". Chat adds nothing after "Element retry requested". The layer and its flag stay, and "Retry element" can be used again. | `build-scene 2` |
| `repair-retry-blocked` | When a returned picture fails the worker's checks, the job shows "Blocked" after one attempt. A card above the Chat messages names the layer and workflow and says "The result failed the artwork or opening checks." The messages add nothing. The layer and its flag stay, and "Retry element" can be used again. | `build-scene 2`; `refinements.test`: "retrying the frame rejects" |
| `repair-cutout` | "Refine cutout": "Keep", "Remove", "Radius", "Undo mark", "Refine marked area". | `journeys.spec`: "two independent concepts"; `build-scene 2` |
| `repair-prompt` | "Refine Left subject", "Describe how the finished prop should look…", "Generate variant". | `journeys.spec`: "two independent concepts" |
| `repair-color` | An exact color request recolors the prop on this computer. | `journeys.spec`: "provider outage" |
| `repair-material` | A material request runs Structure Control in the local app. | `routing.spec`: "default local routing" |
| `repair-shape` | In the local app, a shape request on a prop with room offers "Draw the change" and then "Paint from drawing". | `shape.spec`: "a shape request opens the drawing step" |
| `repair-shape-fallback` | Otherwise the request keeps "Generate variant" and says why. Hosted app: "A shape change needs Structure Control, which isn’t available in the hosted app. The outline may stay the same." No room: "A shape change needs empty space around the prop. Left subject fills its source picture, so the outline may stay the same." | `build-scene 2`, `5`; `shape.spec`: "without the local generator" |
| `repair-shape-again` | "Continue saved drawing" reopens a drawing kept in this browser. "Try again" and "Edit the drawing" repeat or change a painted result, or a rejected one from its card in Chat. The hosted app offers none of these. | `shape.spec`: "a shape request opens the drawing step", "a result that can’t be used", "the hosted app offers no repaint" |
| `repair-compare-methods` | With a local trial on, "Compare both" runs two methods, or "Try Structure Control" runs one for a material. After a run ends without a result, "Start a new comparison" runs both again. After one is applied, "Restore Original" brings the first artwork back so another can be compared. | `redesign.spec`: "compare both in the editor", "a blocked or cancelled method"; `material.spec`: "empty Desktop trial" |
| `repair-compare-apply` | "Compare candidate 1", "Isolated" or "In scene", then "Apply candidate" or "Done reviewing". Chat: "Candidate selected". | `journeys.spec`: "two independent concepts"; `build-scene 2` |
| `repair-upgrade` | A blocked request whose workflow has a newer version offers "Use latest workflow". | `live.spec`: "a blocked workflow upgrade" |

### The plan's table

The rows of
[Today's behavior](../plans/concept-layers.md#todays-behavior-and-what-happens-to-it),
in order, with the names above that record each one.

| Row | Names |
| --- | --- |
| Proposed layers and regions | `review-proposed-layers` |
| Draw regions, name props, make groups | `review-adjust-regions`, `review-layer-names`, `review-group-and-order` |
| Reels fill the opening. Slice 2a added Spin | `scene-reels` |
| Exact grid preview | `review-exact-grid` |
| Painted from words | `build-from-words` |
| Previews, then the first scene | `build-progress`, `build-previews`, `build-first-scene` |
| A frame without an opening | `build-retries`, `build-stopped` |
| Rail and glow flags | `flag-rail-gap`, `flag-rail-restored`, `flag-rail-missing`, `flag-glow-clip` |
| Smooth patch flag | `flag-smooth-patch` |
| Layers list | `scene-layers` |
| Move, resize, hide, lock, undo, compare, save, reopen, History | `scene-move-resize`, `scene-hide-order`, `scene-lock`, `scene-undo`, `scene-compare-concept`, `scene-save-reopen`, `scene-history` |
| Retry one flagged layer | `repair-retry-prop`, `repair-retry-frame`, `repair-retry-background`, `repair-retry-rejected`, `repair-retry-blocked` |
| Regenerate frame | `repair-retry-frame` |
| Regenerate entire background | `repair-retry-background` |
| Local fill | `repair-retry-background`, `flag-local-fill` |
| Refine a cutout | `repair-cutout` |
| Prompted, color, material and shape changes | `repair-prompt`, `repair-color`, `repair-material`, `repair-shape`, `repair-shape-fallback`, `repair-shape-again` |
| Linked glow and shadow | `scene-light` |
| Tours | `scene-tour` |

### Where the app differs from the plan's table

- The table says the artist draws subject regions. The artist can only move,
  resize, rename, reorder and group the five proposed layers.
- A build never says a rail "may be missing" or was restored. It reports only a
  gap. "Extract again" on the frame can report the other two.
- A build never flags a smooth patch in the background. Only a background retry
  does, and a newly built scene offers none. So "Local fill" and "Regenerate
  entire background" can't be reached on a newly built scene.
- "Regenerate frame" and a prop's "Retry element" appear only on a flagged
  layer.
- Besides three rejections of one layer in a row, the seventh rejection across
  all layers stops the build.

### Behaviors the plan doesn't name

Slice 8 needed the owner's answer before it dropped or changed any of these. On
26 December 2026 the owner answered "Yes" to
[the plan's list](../plans/concept-layers.md#slice-8-build-scenes-from-the-concept):
keep each one, except what that list names.

| Name | Question for the owner |
| --- | --- |
| `review-check-positions` | Should concept review still ask the artist to check the proposed positions? |
| `review-reel-grid` | Should the artist still set the number of columns and rows? |
| `review-group-and-order` (order) | Groups are dropped, but should "Move up" and "Move down" go with them? |
| `review-invalid-plan` | Which plan checks stay when a plan has no frame or props? Since Slice 2 such a plan is valid, but today's build stops before painting it. |
| `review-rail-room` | Should the grid placement still need room for rails when the plan has no frame? Since Slice 2 it does not. |
| `review-zoom` | Keep zoom in concept review? |
| `review-variations` | Keep more concepts and side-by-side comparison? |
| `review-confirm` | What should the confirmation say once layers come from the concept? |
| `review-prop-overlap` | Should this warning go, now that no prop has a region? |
| `build-unavailable` | Keep the approval when building is turned off, and ask the artist to confirm again? |
| `build-controls`, `build-states`, `build-interrupted`, `build-chat-requests` | Keep Pause, Resume, Cancel and recovery, with their Chat messages, for the new build? |
| `build-retries` | Keep the limits for a layer with no measurable opening, or stop at the first refusal everywhere? |
| `build-edit-plan`, `build-missing-dependency` | Keep correcting and restarting a stopped build this way? |
| `build-ready-message`, `build-stopped-after-save` | What should Chat ask the artist to inspect, and should flags still appear if the artist cancels after the scene is saved? |
| `build-scene-unavailable` | Keep "Try again" when the finished scene can't be loaded? |
| `build-once` | Should a project still build only one scene? |
| `scene-solo`, `scene-undo` (redo), `scene-hide-order` (order), `scene-pivot`, `scene-artwork-variant`, `scene-select` | Keep these on three-layer scenes? |
| `flag-stays` | Should a flag clear once its repair is applied? |
| `flag-compare` | Should a flag on a concept layer still open a comparison with the concept? |
| `flag-tight-crop`, `flag-local-fill` | Keep these on scenes with props only? |
| `repair-retry-prop` ("Extract again") | Keep cutting a prop again from its own generated picture on scenes with props? |
| `repair-retry-rejected`, `repair-retry-blocked` | Should Chat explain a failed retry, as it explains a blocked one? |
| `repair-compare-methods`, `repair-compare-apply`, `repair-upgrade` | Keep these on scenes with props only, or for concept layers too? |

## What a split scene keeps

Since Slice 8, Build Scene in the local app splits the concept into background,
reels and foreground. This classifies every name above for those three-layer
scenes. "Plan" cites
[the plan's table](../plans/concept-layers.md#todays-behavior-and-what-happens-to-it).
"Owner" cites the owner's "Yes" of 26 December 2026 to
[the list in Slice 8](../plans/concept-layers.md#slice-8-build-scenes-from-the-concept).
Everything stays as recorded above on scenes built before Slice 8, and in
the hosted app while its split settings are off. Where splitting is on, plans
with props are refused instead of building from words.

`split-scene 1` to `8` are the journeys, in order, in
[`split-scene.spec.ts`](../../apps/scenaria/tests/browser/split-scene.spec.ts), and
`split-again 1` to `7` those in
[`split-again.spec.ts`](../../apps/scenaria/tests/browser/split-again.spec.ts).
`split-repair 1` to `5` are those in
[`split-repair.spec.ts`](../../apps/scenaria/tests/browser/split-repair.spec.ts), and
`split-fill 1` to `3` those in
[`split-fill.spec.ts`](../../apps/scenaria/tests/browser/split-fill.spec.ts).

### Changed

| Name | On a three-layer scene | Source | Proof |
| --- | --- | --- | --- |
| `review-proposed-layers` | "Foreground", "Reels" with "Runtime reels", and "Background". The grid starts at the same place as before. | Plan | `split-scene 1` |
| `review-check-positions` | "Check where the reel grid sits before building." | Owner | `split-scene 1` |
| `review-adjust-regions` | Only the grid can be moved and resized. | Plan | `split-scene 1` |
| `review-layer-names` | "Layer name" labels a layer. It guides nothing. | Plan | `split-scene 1` |
| `review-confirm` | The size, the grid, "3 layers" and the revision, then "How to split the picture" with Combined, One pass and Step by step. Nothing is chosen until the models are checked. A way whose models are missing says so and can't be chosen, also when one goes missing before "Confirm build". An app that doesn't split says so instead. | Plan, Owner | `split-scene 1`, `2`, `5`, `6`, `8`; `split-api.test`: "a method whose models are missing" |
| `build-from-words` | The build splits the concept with the chosen way. | Plan | `split-build.test` |
| `build-progress` | Adds the stage: "Splitting the picture", "Taking off the objects", "Finding the reel area" or "Taking off the frame". | Plan | `split-scene 1` |
| `build-unavailable` | The saved approval keeps its way to split. Another one needs "Edit plan", and is refused if another tab asks for it. | Plan | `split-scene 3`, `7`; `split-api.test`: "an approval saved while builds are off", "a confirmation that competes" |
| `build-previews` | "Without the objects" and "Reel area" appear as those stages finish. The finished layers, named "Background", "Panel", "Frame" and "Foreground", come together at the end, because none is finished before the last stage. | Plan | `split-scene 1`; `split-build.test` |
| `build-retries` | A failed stage still gets two retries, and a build six. A concept with no reel area stops at the first refusal. | Plan, Owner | `split-stops.test` |
| `build-stopped` | Chat and the heading say at which stage and why, then "Try another way to split the picture, or edit the plan. Finished steps are saved." "Try another way to split" opens the choice. A lost or damaged saved picture stops it too, and so do three results that can't be used. Chat says which. | Owner | `split-scene 4`; `split-stops.test` |
| `build-missing-dependency` | Names the missing model, then "Restore it, or choose another way to split the picture. Finished steps are saved." | Owner | `split-stops.test` |
| `build-ready-message` | "Scene ready for editing. Spin the reels and compare the layers with the approved concept." | Owner | `split-scene 1` |
| `build-stopped-after-save` | The scene stays. "Review incomplete. Keep editing, and compare the layers with the approved concept." Cancelling there still leaves only "Cancellation requested". | Owner | `split-stops.test` |
| `scene-layers` | "Foreground", "Reels" with "Frame", "Runtime reels" and "Panel", and "Background". Without a separate frame, "Frame" and "Panel" are missing and the background is flagged. | Plan | `split-scene 1`, `4` |
| `scene-reels` | Only the reel mask cuts the symbols. | Plan | `split-build.test`; `reels.test` |
| `flag-stays` | Stays for every flag, as long as the scene shows the split that raised it. The warning that the grid doesn't fit isn't a flag, and goes once it fits. | Owner, Plan | `reels.spec`; `split-again 2` |
| `scene-lock` | Also asks before another split is used, if a layer's or group's artwork is locked, or if a Frame or Panel that would leave has any lock. | Plan | `split-again 3`; `split-again.test`: "settings, locks and pivots" |
| `scene-undo` | Using another split is one step. | Plan | `split-again 1`; `split-again.test`: "a scene is split again" |
| `scene-history` | A version that shows another split starts with "Every layer · Use another split of the picture". A Frame or Panel that comes back this way is unlocked. | Plan | `split-again 3`; `split-again.test`: "settings, locks and pivots", "restoring a version" |
| `scene-save-reopen` | Every finished split stays listed too, and can be brought back. | Plan | `split-again 2` |

One new flag, on the background: "The frame couldn’t be separated, so it stays in
the background. The reels still play inside it." (`split-scene 4`).

New since Slice 8a, only in the local app:

| Name | What the artist can do | Proof |
| --- | --- | --- |
| `split-again` | "Split again" asks "How to split the picture", with the way in use chosen. The scene stays, and can be edited, while Chat shows the stages. A refused, failed or cancelled split changes nothing, and Chat says why. One runs at a time, and one whose answer was lost still counts as started. | `split-again 1`, `4`, `5`; `split-again.test`: "a refused, failed, cancelled or interrupted split"; `split-api.test`: "the local app splits a finished scene again" |
| `split-compare` | "Compare splits" shows the scene and any finished split, both with the artist's placement. "Spin both" and "Show in both" change only this view. A layer in a hidden group shows as hidden. They go one above the other where that makes them larger. | `split-again 1`, `2`, `4`, `5` |
| `split-apply` | "Apply" swaps every layer and the reel mask at once. Names, places, sizes, pivots, order, visibility, locks and the grid stay. It works only on the scene that was compared, once both are drawn, and the comparison stays open until it is saved. If the grid doesn't fit the new reel area, "Fit grid" is offered. | `split-again 1`, `3`, `5`, `6`; `split-again.test`: "a swap has to be one finished split" |
| `split-layers` | A Frame or Panel that only the new split has comes in beside the reels, visible and unlocked. One it lacks leaves, and comes back later as the scene last showed it. | `split-again 2`; `split-again.test`: "a Frame and Panel" |
| `split-words` | A scene painted from words can't be split again, and says so when nothing is selected. | `split-again 7` |

New since Slice 9, on every three-layer scene:

| Name | What the artist can do | Proof |
| --- | --- | --- |
| `layer-refine` | "Refine" on the Foreground, the Frame or Runtime reels opens the concept with everything outside that layer shaded. "Keep", "Remove", "Radius" and "Undo mark" work as on a prop, with a mouse or a finger, also on an enlarged part. "Refine marked area" needs no image model, and the scene stays. Marks that change nothing, leave no reel area or uncover a gap beside the reels stop with the reason in Chat. So do marks that leave the reel area in parts, with a hole, or out through the Frame. | `split-repair 1`, `2`, `4`; `split-repair.test`: "marks that can’t be used", "stays one whole opening" |
| `layer-refine-compare` | "Compare candidate" shows the scene and the corrected one, as "Compare splits" does. "Apply" swaps every layer and the reel mask in one step, and Undo brings them all back. | `split-repair 1`; `split-repair.test`: "a Remove mark" |
| `layer-refine-keyboard` | From the keyboard, "Refine" moves to the marks, "Compare candidate" to "Keep current scene", and closing goes back to where it was opened. "Apply" moves to the scene. | `split-repair 4` |
| `layer-refine-lost` | When the answer to "Refine marked area" is lost, asking again on the same layers doesn't make a second candidate, also after a layer has moved. | `split-repair 5` |
| `layer-refine-again` | A candidate in the scene can be corrected further. The next one still belongs to the same split. | `split-repair.test`: "Keep marks" |
| `layer-refine-restore` | "Restore Original" goes back to the split's own layers. The candidates stay listed, also after reopening. | `split-repair 1` |
| `layer-refine-other-split` | A candidate can be applied only while the scene shows its split. On another one, "Apply" is off and says to bring that split back first. The server refuses it too. Undo, Redo and History still work. | `split-repair 3`; `split-repair.test`: "applied only while" |

New since Slice 9a, on every three-layer scene in the local app:

| Name | What the artist can do | Proof |
| --- | --- | --- |
| `layer-fill` | "Local fill" on the Background, the Panel or the Frame shows that layer with the part that the scene shows shaded. "Fill" and "Erase" mark a hidden area, with a mouse or a finger. "Fill marked area" changes every hidden pixel that shows as marked and no other, and the scene at rest stays. | `split-fill 1`, `3`; `split-fill.test`: "changes every marked pixel", "changes only what is hidden", "a soft edge" |
| `layer-fill-refused` | Marks with nothing hidden under them, and a missing model, are refused with the reason, and the marks stay. A result that leaves the area nearly as it was makes no candidate, and Chat says so. Another try uses another seed. | `split-fill 1`, `2`; `split-fill.test`: "marks on what the scene shows" |
| `layer-fill-smooth` | A fill of the Background that leaves a smooth rectangle amid texture, where there was none, is ready all the same. Chat adds: "A part of the filled area is unusually smooth, so compare it with the scenery around it." | `split-fill.test`: "smoother than the scenery", "unusually smooth" |
| `layer-fill-compare` | A filled candidate is compared, applied, undone, restored and reopened as a corrected edge is, and belongs to its split. | `split-fill 1`; `split-fill.test`: "a gap in the Frame", "belongs to its own split" |
| `layer-fill-hosted` | An app that doesn't split offers no "Local fill" on a split's layer, and its server refuses one. | `split-fill 2`; `split-api.test`: "or to fill a layer" |

### Dropped

| Name | Why | Source |
| --- | --- | --- |
| `review-group-and-order` | Three fixed layers need no groups or order. | Plan, Owner |
| `review-prop-overlap` | No prop has a region. | Owner |
| `review-rail-room`, and the part of `review-invalid-plan` about the frame's region | The plan has no frame region. | Owner |
| `flag-rail-gap`, `flag-rail-restored`, `flag-rail-missing`, `flag-glow-clip` | The frame and objects are the concept's own. | Plan |
| `scene-artwork-variant` | It would mix the layers of two splits. The server refuses it too (`split-stops.test`). `split-apply` swaps all of them instead. | Owner |
| `repair-retry-frame`, `repair-retry-background` | One layer painted again wouldn't match the others. The server refuses it too (`split-stops.test`). `split-again` splits the whole picture again, `layer-refine` corrects an edge, and Slice 9a repairs a hidden area. | Plan |

### Only on scenes with props

A three-layer scene has no props, so these have nothing to work on. They stay on
every scene with props (Plan, Owner): `scene-light`, `flag-tight-crop`,
`flag-local-fill`, `repair-retry-prop`, `repair-retry-rejected`,
`repair-retry-blocked`, `repair-cutout`, which `layer-refine` replaces, `repair-prompt`,
`repair-color`, `repair-material`, `repair-shape`, `repair-shape-fallback`,
`repair-shape-again`, `repair-compare-methods`, `repair-compare-apply` and
`repair-upgrade`. `flag-smooth-patch` comes only from a background retry. On a
three-layer scene, `layer-fill-smooth` replaces it.

### Kept

`review-reel-grid`, `review-exact-grid`, `review-zoom`, `review-variations`, the
other checks of `review-invalid-plan`, `build-first-scene`,
`build-scene-unavailable`, `build-controls`, `build-interrupted`,
`build-chat-requests`, `build-states`, `build-edit-plan`, `build-once`,
`scene-select`, `scene-move-resize`, `scene-hide-order`, `scene-solo`,
`scene-compare-concept`, `scene-pivot`, `scene-tour` and `flag-compare`.
