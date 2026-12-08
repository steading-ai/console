// How the focused node's sticky header fits the side panel (console#51).
//
// The header comes in two blocks: its name (reference, state, title) and the
// rest (tags, times, epic, hold). Normally both stick at the panel's top.
// When the header, at its full height, would take more than a third of the
// panel, its title clamps to two lines and a hold's reason to one ("tall").
// When even clamped it would take more than half, only the name sticks and
// the rest scrolls away with the content ("compact"), so a short panel (a
// phone held sideways) keeps room to read.
//
// Each decision needs a few pixels' margin to change its mind: the full
// height is rebuilt from whole-pixel scrollHeights against a fractional
// box, and a header right at a threshold would otherwise flip on every
// frame (the clamp changes the very height being measured).

export const HEAD_MARGIN = 4;

export interface HeadSizes {
  // Rendered heights of the two blocks, as they are now.
  name: number;
  rest: number;
  // Height hidden by clamping, now (scrollHeight − clientHeight, summed).
  hidden: number;
  // The panel's visible height.
  panel: number;
}

export interface HeadLayout {
  tall: boolean;
  compact: boolean;
}

const past = (value: number, limit: number, was: boolean) => value > limit + (was ? -HEAD_MARGIN : HEAD_MARGIN);

export function headLayout(was: HeadLayout, s: HeadSizes): HeadLayout {
  const shown = s.name + s.rest;
  const tall = past(shown + s.hidden, s.panel / 3, was.tall);
  // Judged on the clamped height, so only once the clamp has rendered
  // (`was.tall`): a fresh load and a resize then agree.
  const compact = tall && was.tall && past(shown, s.panel / 2, was.compact);
  return { tall, compact };
}
