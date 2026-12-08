/** Attribute on each new comment in the preview; the jump keys move between them. */
export const NEW_COMMENT_ATTR = "data-new-comment";
/** Attribute on the preview's scroll container. */
export const PREVIEW_SCROLL_ATTR = "data-preview-scroll";
/** Attribute on the preview's sticky top bar, which covers the top of the scroll area. */
export const PREVIEW_TOP_ATTR = "data-preview-top";

const MARGIN = 8;

let lastTarget: HTMLElement | null = null;

/**
 * Scrolls the next (`1`) or previous (`-1`) new comment in the preview to the top of the visible
 * area, relative to what is on screen now, and flashes it. Returns false when there is none.
 */
export function jumpToNewComment(direction: 1 | -1): boolean {
  const pane = document.querySelector<HTMLElement>(`[${PREVIEW_SCROLL_ATTR}]`);
  if (!pane) return false;
  const topBar = pane.querySelector<HTMLElement>(`[${PREVIEW_TOP_ATTR}]`);
  const viewTop = pane.getBoundingClientRect().top + (topBar?.offsetHeight ?? 0);
  const targets = [...pane.querySelectorAll<HTMLElement>(`[${NEW_COMMENT_ATTR}]`)];
  const offset = (el: HTMLElement) => el.getBoundingClientRect().top - viewTop;
  let index =
    direction === 1
      ? targets.findIndex((el) => offset(el) > MARGIN + 1)
      : targets.findLastIndex((el) => offset(el) < MARGIN - 1);
  // At the bottom of the pane the last jump could not scroll its target to the top, so the same
  // target would be found again. Anywhere else, the user may have scrolled back up since.
  const last = lastTarget ? targets.indexOf(lastTarget) : -1;
  const atEnd = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1;
  if (direction === 1 && atEnd && index !== -1 && last >= index) index = last + 1;
  const target = targets[index];
  if (!target) return false;
  lastTarget = target;
  pane.scrollTo({ top: pane.scrollTop + offset(target) - MARGIN });
  target.animate([{ outline: "2px solid var(--accent)" }, { outline: "2px solid transparent" }], {
    duration: 1200,
    easing: "ease-out",
  });
  return true;
}
