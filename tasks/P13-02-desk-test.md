# Foundation tutorial-state kit desk test

The owner selected the Foundation tutorial-state kit and approved the private 0 SEK desk test only. The test uses public examples and original synthetic material. The [decision packet](P13-02.md) sets a two-hour work cap and a 15-minute assembly and check cap for one material gap. Stop when at least eight states are covered, no meaningful accessibility or setup improvement can be demonstrated, or the work cap is reached.

## Fixed sample and scoring

The following three public examples were fixed before inspection:

1. [W3C APG basic carousel example](https://www.w3.org/WAI/ARIA/apg/patterns/carousel/examples/carousel-1-prev-next/).
2. [W3C APG modal dialog example](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/).
3. [W3C APG disclosure FAQ example](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-faq/).

Allow ordinary native HTML controls and the previously identified [Kenney Input Prompts](https://kenney-assets.itch.io/input-prompts) in addition to the three fixed examples. Count a state if the free pieces reproduce its described behavior with relabeling, markup, styling, and wiring a transition to an existing callback. Count combinations across sources. A graphic alone leaves a behavior uncovered. Behavior requiring a new mechanism for interpreting input, evaluating conflicts or coordinating evolving game state is a gap unless demonstrated by the fixed examples. Check that control names can stay readable in text, controls can be used from a keyboard, and focus can be visible.

| State | Required behavior |
| --- | --- |
| 1. Start | Explain the first objective and let the player start with a named keyboard-operable control. |
| 2. Navigate | Go to the previous or next instruction, with a visible and announced step position. |
| 3. Choose control preset | Select and submit one of two named keyboard-control presets before starting. |
| 4. Show hint | Reveal and hide extra guidance while keeping the main instruction available. |
| 5. Pause | Open a pause overlay, keep keyboard focus inside, and return focus when resuming. |
| 6. Retry | Flag a missing required practice choice and allow immediate correction and retry. |
| 7. Finish | Display a completion message with separate Continue and Replay actions. |
| 8. Change control mode | When the game changes mode, update the active action labels and the keyboard prompt together, and announce the change. |
| 9. Remap a key | Capture a new key, reject a conflict with another action, and allow cancellation without changing the binding. |
| 10. Confirm a practiced action | Observe the required gameplay input in the active tutorial step, advance once and announce completion while preserving keyboard focus. |

If at most seven states are covered, attempt the first uncovered state in numerical order, using the fixed sample as the baseline. Only advance if the original example meets all three accessibility checks within 15 minutes and demonstrates meaningful accessibility or setup improvement. Report coverage of this fixed desk sample.

## Observed result

**Stop. The free baseline covered eight of ten states.** This is a source-based comparison of documented interactions and plausible composition within the desk-test rule. No cross-browser or assistive-technology execution was part of this score.

| State | Covered | Evidence and scoring |
| --- | --- | --- |
| 1. Start | Yes | A text objective and a named native button invoke the existing start callback. [MDN button](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button). |
| 2. Navigate | Yes | The carousel provides previous/next buttons and a manually updated live region. Including the step position in the visible slide text makes it readable and part of the update. [W3C carousel](https://www.w3.org/WAI/ARIA/apg/patterns/carousel/examples/carousel-1-prev-next/). |
| 3. Choose control preset | Yes | Group named radio options and submit the selected value with a native button. [MDN radio inputs](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/radio). |
| 4. Show hint | Yes | A named disclosure reveals its controlled content with Space or Enter. Keep the primary instruction outside the disclosed content. [W3C disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-faq/). |
| 5. Pause | Yes | The example confines Tab and Shift+Tab to the modal and returns focus to the opener in its standard close flow. An existing pause or resume callback can attach to that transition. [W3C dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/). |
| 6. Retry | Yes | Native radio-group validation blocks submission when the required selection is absent and prompts for correction. The same form can then be resubmitted. [MDN radio validation](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/radio#validation). |
| 7. Finish | Yes | A named completion dialog can offer two text buttons bound to the existing Continue and Replay actions. [W3C dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/), [MDN button](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button). |
| 8. Change control mode | Yes | This is the deciding judgment. Wire an existing mode-change callback to select the matching panel in the carousel's manually updated live region. A panel carries the action label and key prompt together as text. Glyphs are available as optional decoration. This uses the documented panel switch and requires the game to supply the mode event. [W3C live region](https://www.w3.org/WAI/ARIA/apg/patterns/carousel/examples/carousel-1-prev-next/), [MDN keyboard input](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/kbd), [Kenney Input Prompts](https://kenney-assets.itch.io/input-prompts). |
| 9. Remap a key | No | The examples provide controls and prompts but supply no capture, conflict detection, or cancel-without-write behavior as a unit. |
| 10. Confirm a practiced action | No | Buttons demonstrate UI activation. The sample lacks the mechanism to validate a gameplay input against a tutorial step and consume that event exactly once while retaining focus. |

Eight covered states triggers the pre-agreed stop. The timed original example was conditional on seven or fewer and was skipped. This result is sensitive to state 8's existing-callback assumption. The score concerns supply of free interaction patterns in this sample. Paid demand remains unmeasured.

The sample was fixed on 2026-12-12 at 17:06:39 UTC before opening the three examples. The stop was recorded at 17:07:35 UTC. The preread protocol SHA-256 was `1488a8171428388c37ef8da5ed8d5aa325e8d64961bc545ade930cbe98fc42a4`. No new spend or participant time was incurred. The [replayable result](research/P13-02-desk-test.json) uses the local research store.
