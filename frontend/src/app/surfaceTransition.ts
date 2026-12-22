import homeStyles from "../features/home/HomeScene.module.css";

type TransitionInput = {
  home: HTMLElement;
  workspace: HTMLElement;
  paper: HTMLElement;
  bookId: string;
  duration: number;
  reverse: boolean;
};

// The real workspace loads documents asynchronously. Keep the desk visible until
// the destination exists, then let resize/layout effects settle before measuring.
export async function waitForWorkspace(workspace: HTMLElement, signal: AbortSignal) {
  await new Promise<void>((resolve) => {
    const done = () => {
      observer.disconnect();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const observer = new MutationObserver(() => {
      if (workspace.querySelector('[data-content-ready="true"]')) done();
    });
    observer.observe(workspace, { subtree: true, attributes: true, childList: true });
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted || workspace.querySelector('[data-content-ready="true"]')) done();
  });
  if (!signal.aborted)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
}

// Carry the selected book into the editor without replacing its visual identity.
// HomeScene stays mounted so the cover is the same object in both directions.
export function surfaceTransition({
  home,
  workspace,
  paper,
  bookId,
  duration,
  reverse,
}: TransitionInput) {
  const scene = home.querySelector<HTMLElement>(`.${homeStyles.scene}`);
  const books = home.querySelectorAll<HTMLElement>(`.${homeStyles["book-object"]}`);
  const book = [...books].find((element) => element.dataset.bookId === bookId);
  if (!scene || !book) return { finished: Promise.resolve(), cancel: () => {} };
  const origin = scene.getBoundingClientRect();
  const paperBox = paper.getBoundingClientRect();
  const toolbarBottom = paper.querySelector(".panel-toolbar")?.getBoundingClientRect().bottom;
  const paperTop =
    toolbarBottom ??
    (paper.classList.contains("document-content") ? paperBox.top + 52 : paperBox.top);
  const target = {
    left: paperBox.left + 4,
    top: paperTop,
    width: paperBox.width - 8,
    height: paperBox.bottom - paperTop - 8,
  };
  const bookStyle = getComputedStyle(book);
  const paperColor = getComputedStyle(paper).getPropertyValue("--bg-canvas").trim() || "#ffffff";
  const animations: Animation[] = [];
  const savedStyles = new Map<HTMLElement, string | null>();
  function setTemporary(element: HTMLElement, css: Partial<CSSStyleDeclaration>) {
    if (!savedStyles.has(element)) savedStyles.set(element, element.getAttribute("style"));
    Object.assign(element.style, css);
  }
  function animate(element: Element | null, keyframes: Keyframe[], easing = "linear") {
    if (!element) return;
    const animation = element.animate(keyframes, {
      duration,
      fill: "both",
      easing,
      direction: reverse ? "reverse" : "normal",
    });
    animation.pause();
    animation.currentTime = 0;
    animations.push(animation);
  }
  const q = (name: string) => book.querySelector<HTMLElement>(`.${homeStyles[name]}`);
  // Normalize the desk/Showcase scale before changing the paper's dimensions.
  // Otherwise its interpolated scale multiplies the new width and overshoots.
  const matrix = new DOMMatrixReadOnly(bookStyle.transform);
  const source = book.getBoundingClientRect();
  const sourceWidth = parseFloat(bookStyle.width) * Math.hypot(matrix.a, matrix.b);
  const sourceHeight = parseFloat(bookStyle.height) * Math.hypot(matrix.c, matrix.d);
  const angle = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
  const startTransform = `translate(${source.left + source.width / 2 - sourceWidth / 2 - origin.left}px, ${source.top + source.height / 2 - sourceHeight / 2 - origin.top}px) rotate(${angle}deg) scale(1)`;
  const startWidth = `${sourceWidth}px`;
  const startHeight = `${sourceHeight}px`;
  const targetTransform = `translate(${target.left - origin.left}px, ${target.top - origin.top}px) rotate(0deg) scale(1)`;
  const liftedTransform = `translate(${source.left + source.width / 2 - sourceWidth / 2 - origin.left}px, ${source.top + source.height / 2 - sourceHeight / 2 - origin.top - 12}px) rotate(0deg) scale(1)`;
  setTemporary(book, {
    transition: "none",
    zIndex: "100",
    outline: "none",
    backgroundColor: paperColor,
    borderRadius: "4px",
  });
  setTemporary(scene, { transition: "none", background: "transparent" });

  animate(
    book,
    [
      {
        transform: startTransform,
        width: startWidth,
        height: startHeight,
        borderRadius: "4px",
        offset: 0,
      },
      {
        transform: liftedTransform,
        width: startWidth,
        height: startHeight,
        borderRadius: "4px",
        offset: 0.14,
      },
      {
        transform: liftedTransform,
        width: startWidth,
        height: startHeight,
        borderRadius: "4px",
        offset: 0.34,
        easing: "cubic-bezier(.22,.7,.22,1)",
      },
      {
        transform: targetTransform,
        width: `${target.width}px`,
        height: `${target.height}px`,
        borderRadius: "8px",
        offset: 0.86,
      },
      {
        transform: targetTransform,
        width: `${target.width}px`,
        height: `${target.height}px`,
        borderRadius: "8px",
        offset: 1,
      },
    ],
    "linear",
  );
  animate(book, [
    { opacity: 1, offset: 0 },
    { opacity: 1, offset: 0.48 },
    { opacity: 0, visibility: "hidden", offset: 0.88 },
    { opacity: 0, visibility: "hidden", offset: 1 },
  ]);
  const physical = q("book-physical");
  if (physical)
    animate(physical, [
      { transform: getComputedStyle(physical).transform },
      { transform: "none", offset: 0.36 },
      { transform: "none" },
    ]);
  animate(q("book-back"), [
    {
      backgroundColor: getComputedStyle(q("book-back") ?? book).backgroundColor,
    },
    { backgroundColor: paperColor, offset: 0.14 },
    { backgroundColor: paperColor },
  ]);
  const jacket = q("book-jacket");
  if (jacket) {
    setTemporary(jacket, { transformOrigin: "left center" });
    animate(jacket, [
      { transform: "translateZ(4px) rotateY(0deg)", opacity: 1, offset: 0 },
      { transform: "translateZ(4px) rotateY(-12deg)", opacity: 1, offset: 0.1 },
      { transform: "translateZ(4px) rotateY(-68deg)", opacity: 1, offset: 0.3 },
      { transform: "translateZ(4px) rotateY(-105deg)", opacity: 0.35, offset: 0.46 },
      { transform: "translateZ(4px) rotateY(-145deg)", opacity: 0, offset: 0.62 },
      { transform: "translateZ(4px) rotateY(-145deg)", opacity: 0, offset: 1 },
    ]);
  }
  for (const name of [
    "desk-book-title",
    "page-edge-right",
    "page-edge-bottom",
    "book-binding",
    "book-contact-shadow",
  ]) {
    const element = q(name);
    if (element)
      animate(element, [
        { opacity: getComputedStyle(element).opacity },
        { opacity: 0, offset: 0.25 },
        { opacity: 0 },
      ]);
  }
  const shadow = q("book-shadow");
  if (shadow)
    animate(shadow, [
      {
        opacity: getComputedStyle(shadow).opacity,
        filter: getComputedStyle(shadow).filter,
      },
      { opacity: 0.08, filter: "blur(26px)", offset: 0.4 },
      { opacity: 0, filter: "blur(12px)" },
    ]);
  for (const other of books)
    if (other !== book)
      animate(other, [
        { opacity: getComputedStyle(other).opacity },
        { opacity: 0, visibility: "hidden", offset: 0.3 },
        { opacity: 0, visibility: "hidden" },
      ]);
  for (const name of ["brand-area", "settings-icon", "book-story", "desk-footer"]) {
    const element = home.querySelector<HTMLElement>(`.${homeStyles[name]}`);
    if (element)
      animate(element, [
        { opacity: getComputedStyle(element).opacity },
        { opacity: 0, visibility: "hidden", offset: 0.22 },
        { opacity: 0, visibility: "hidden" },
      ]);
  }
  for (const name of [
    "desk-ground",
    "material-grain",
    "window-light",
    "scene-vignette",
    "atmospheres",
  ]) {
    const element = home.querySelector<HTMLElement>(`.${homeStyles[name]}`);
    if (element)
      animate(element, [
        { opacity: getComputedStyle(element).opacity, offset: 0 },
        { opacity: getComputedStyle(element).opacity, offset: 0.2 },
        { opacity: 0, offset: 0.72 },
        { opacity: 0 },
      ]);
  }
  animate(paper, [
    { opacity: 0, visibility: "hidden" },
    { opacity: 0, visibility: "hidden", offset: 0.48 },
    { opacity: 1, offset: 0.86 },
    { opacity: 1 },
  ]);
  const leftWidth =
    (workspace.querySelector(".directory-sidebar")?.getBoundingClientRect().width ?? 232) + 52;
  const rightWidth =
    workspace.querySelector(".workspace-chat")?.getBoundingClientRect().width ?? 360;
  for (const [selector, x] of [
    [".activity-region", -leftWidth],
    [".directory-sidebar", -leftWidth],
    [".workspace-chat", rightWidth],
  ] as const) {
    animate(
      workspace.querySelector(selector),
      [
        { transform: `translateX(${x}px)`, offset: 0 },
        { transform: `translateX(${x}px)`, offset: 0.28, easing: "cubic-bezier(.22,.72,.22,1)" },
        { transform: "translateX(0)", offset: 0.94 },
        { transform: "translateX(0)", offset: 1 },
      ],
      "linear",
    );
  }
  for (const element of workspace.querySelectorAll(
    ".reference-sheet:not([inert]), .desk-pile:not([inert]), .folded-chat",
  )) {
    const from = element.matches(".reference-sheet") ? "-20px 12px" : "0 12px";
    animate(element, [
      { opacity: 0, visibility: "hidden", translate: from, offset: 0 },
      { opacity: 0, visibility: "hidden", translate: from, offset: 0.55, easing: "ease" },
      { opacity: 1, translate: "0 0", offset: 1 },
    ]);
  }
  for (const animation of animations) animation.play();
  return {
    finished: Promise.all(animations.map((animation) => animation.finished)),
    cancel() {
      for (const animation of animations) animation.cancel();
      for (const [element, original] of savedStyles) {
        if (original === null) element.removeAttribute("style");
        else element.setAttribute("style", original);
      }
    },
  };
}
