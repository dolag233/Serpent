export interface MediaTarget {
  kind: 'image' | 'video' | 'audio';
  mediaUrl: string;
  /** Local file pages need the rendered element to create an upload payload. */
  sourceElement?: HTMLImageElement | HTMLVideoElement | HTMLAudioElement;
  /** Some Chromium file-page drags expose the original File in DataTransfer. */
  sourceFile?: File;
}

const MEDIA_SEARCH_ANCESTOR_LEVELS = 8;
const MEDIA_SEARCH_DESCENDANT_DEPTH = 6;

export function isHttpUrl(value: string | undefined | null): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isFileUrl(value: string | undefined | null): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === 'file:';
  } catch {
    return false;
  }
}

export function isSupportedMediaUrl(value: string | undefined | null): value is string {
  return isHttpUrl(value) || isFileUrl(value);
}

export function pickLargestSrcsetUrl(srcset: string): string | undefined {
  let bestUrl: string | undefined;
  let bestWidth = -1;

  for (const candidate of srcset.split(',')) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;

    const parts = trimmed.split(/\s+/);
    const url = parts[0];
    const descriptor = parts[1];
    if (!isSupportedMediaUrl(url)) continue;

    let width = 0;
    if (descriptor?.endsWith('w')) {
      width = Number.parseInt(descriptor.slice(0, -1), 10);
    } else if (descriptor?.endsWith('x')) {
      width = Number.parseFloat(descriptor.slice(0, -1)) * 1000;
    } else if (!descriptor) {
      width = 1;
    }

    if (!Number.isFinite(width)) continue;
    if (width >= bestWidth) {
      bestWidth = width;
      bestUrl = url;
    }
  }

  return bestUrl;
}

/** Parse the first http(s) URL from a CSS `background-image` value. */
export function extractHttpUrlFromCssBackgroundImage(
  backgroundImage: string,
): string | undefined {
  if (!backgroundImage || backgroundImage === 'none') return undefined;

  for (const layer of backgroundImage.split(',')) {
    const match = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"]+))\s*\)/i.exec(layer.trim());
    const raw = match?.[1] ?? match?.[2] ?? match?.[3];
    if (isSupportedMediaUrl(raw)) return raw;
  }

  return undefined;
}

function readImageDataUrl(img: HTMLImageElement): string | undefined {
  const dataset = img.dataset;
  const candidates = [
    img.currentSrc,
    img.src,
    img.getAttribute('data-src'),
    img.getAttribute('data-original'),
    img.getAttribute('data-orig-img'),
    img.getAttribute('data-pin-media'),
    img.getAttribute('data-lazy-src'),
    img.getAttribute('data-original-src'),
    img.getAttribute('data-image-url'),
    img.getAttribute('data-url'),
    img.getAttribute('data-fallback-src'),
    dataset.src,
    dataset.original,
    dataset.origImg,
    dataset.pinMedia,
    dataset.lazySrc,
    dataset.originalSrc,
    dataset.imageUrl,
    dataset.url,
    dataset.fallbackSrc,
  ];

  for (const candidate of candidates) {
    if (isSupportedMediaUrl(candidate)) return candidate;
  }

  return undefined;
}

export function mediaUrlFromImage(img: HTMLImageElement): string | undefined {
  const srcset = img.srcset || img.getAttribute('data-srcset') || img.dataset.srcset || '';
  if (srcset) {
    const fromSrcset = pickLargestSrcsetUrl(srcset);
    if (isSupportedMediaUrl(fromSrcset)) return fromSrcset;
  }

  const direct = readImageDataUrl(img);
  if (isSupportedMediaUrl(direct)) return direct;
  return undefined;
}

function mediaUrlFromMediaElement(
  media: HTMLMediaElement,
  extraAttribute: 'data-video-src' | 'data-audio-src',
  extraDatasetKey: 'videoSrc' | 'audioSrc',
  allowSourceSrcset: boolean,
): string | undefined {
  const current =
    media.currentSrc ||
    media.src ||
    media.getAttribute('data-src') ||
    media.getAttribute(extraAttribute) ||
    media.dataset.src ||
    media.dataset[extraDatasetKey] ||
    '';
  if (isSupportedMediaUrl(current)) return current;

  for (const source of media.querySelectorAll('source')) {
    if (allowSourceSrcset) {
      const sourceSrcset = source.srcset || source.getAttribute('data-srcset') || '';
      if (sourceSrcset) {
        const fromSrcset = pickLargestSrcsetUrl(sourceSrcset);
        if (isSupportedMediaUrl(fromSrcset)) return fromSrcset;
      }
    }
    const sourceUrl = source.src || source.getAttribute('data-src') || '';
    if (isSupportedMediaUrl(sourceUrl)) return sourceUrl;
  }

  return undefined;
}

export function mediaUrlFromVideo(video: HTMLVideoElement): string | undefined {
  return mediaUrlFromMediaElement(video, 'data-video-src', 'videoSrc', true);
}

export function mediaUrlFromAudio(audio: HTMLAudioElement): string | undefined {
  return mediaUrlFromMediaElement(audio, 'data-audio-src', 'audioSrc', false);
}

export function mediaFromElement(element: Element): MediaTarget | null {
  if (element instanceof HTMLImageElement) {
    const mediaUrl = mediaUrlFromImage(element);
    if (!mediaUrl) return null;
    return isFileUrl(mediaUrl)
      ? { kind: 'image', mediaUrl, sourceElement: element }
      : { kind: 'image', mediaUrl };
  }

  if (element instanceof HTMLVideoElement) {
    const mediaUrl = mediaUrlFromVideo(element);
    if (!mediaUrl) return null;
    return isFileUrl(mediaUrl)
      ? { kind: 'video', mediaUrl, sourceElement: element }
      : { kind: 'video', mediaUrl };
  }

  if (element instanceof HTMLAudioElement) {
    const mediaUrl = mediaUrlFromAudio(element);
    if (!mediaUrl) return null;
    return isFileUrl(mediaUrl)
      ? { kind: 'audio', mediaUrl, sourceElement: element }
      : { kind: 'audio', mediaUrl };
  }

  if (element instanceof HTMLPictureElement) {
    const img = element.querySelector('img');
    if (img) return mediaFromElement(img);
  }

  if (typeof SVGImageElement !== 'undefined' && element instanceof SVGImageElement) {
    const href = element.getAttribute('href') ?? element.getAttribute('xlink:href');
    if (isSupportedMediaUrl(href)) return { kind: 'image', mediaUrl: href };
  }

  return null;
}

function mediaFromBackgroundImage(element: Element): MediaTarget | null {
  const inlineBackground =
    element instanceof HTMLElement ? element.style.backgroundImage : '';
  const computedBackground = getComputedStyle(element).backgroundImage;
  const mediaUrl =
    extractHttpUrlFromCssBackgroundImage(inlineBackground)
    ?? extractHttpUrlFromCssBackgroundImage(computedBackground);
  return mediaUrl ? { kind: 'image', mediaUrl } : null;
}

function elementContainsPoint(
  element: Element,
  clientX: number,
  clientY: number,
): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    clientX >= rect.left
    && clientX <= rect.right
    && clientY >= rect.top
    && clientY <= rect.bottom
  );
}

function elementDisplayArea(element: Element): number {
  const rect = element.getBoundingClientRect();
  return Math.max(0, rect.width) * Math.max(0, rect.height);
}

function findLargestElementContainingPoint<T extends Element>(
  root: Element,
  clientX: number,
  clientY: number,
  maxDepth: number,
  matches: (element: Element) => element is T,
): T | null {
  const best: { current: { element: T; area: number } | null } = {
    current: null,
  };

  const walk = (element: Element, depth: number) => {
    if (matches(element) && elementContainsPoint(element, clientX, clientY)) {
      const area = elementDisplayArea(element);
      if (area > 0 && (!best.current || area > best.current.area)) {
        best.current = { element, area };
      }
    }

    if (depth >= maxDepth) return;
    for (const child of element.children) {
      walk(child, depth + 1);
    }
  };

  walk(root, 0);
  return best.current?.element ?? null;
}

function isImageElement(element: Element): element is HTMLImageElement {
  return element instanceof HTMLImageElement;
}

function isVideoElement(element: Element): element is HTMLVideoElement {
  return element instanceof HTMLVideoElement;
}

function isAudioElement(element: Element): element is HTMLAudioElement {
  return element instanceof HTMLAudioElement;
}

function findMediaUnderPointInScope(
  hit: Element,
  clientX: number,
  clientY: number,
): MediaTarget | null {
  let scope: Element | null = hit;

  for (let level = 0; level < MEDIA_SEARCH_ANCESTOR_LEVELS && scope; level += 1) {
    const image = findLargestElementContainingPoint(
      scope,
      clientX,
      clientY,
      MEDIA_SEARCH_DESCENDANT_DEPTH,
      isImageElement,
    );
    if (image) {
      const media = mediaFromElement(image);
      if (media) return media;
    }

    const video = findLargestElementContainingPoint(
      scope,
      clientX,
      clientY,
      MEDIA_SEARCH_DESCENDANT_DEPTH,
      isVideoElement,
    );
    if (video) {
      const media = mediaFromElement(video);
      if (media) return media;
    }

    const audio = findLargestElementContainingPoint(
      scope,
      clientX,
      clientY,
      MEDIA_SEARCH_DESCENDANT_DEPTH,
      isAudioElement,
    );
    if (audio) {
      const media = mediaFromElement(audio);
      if (media) return media;
    }

    scope = scope.parentElement;
  }

  return null;
}

export function collectHitElements(
  documentRoot: Document,
  clientX: number,
  clientY: number,
  composedPath?: EventTarget[],
): Element[] {
  const seen = new Set<Element>();
  const ordered: Element[] = [];

  const push = (element: Element) => {
    if (seen.has(element)) return;
    seen.add(element);
    ordered.push(element);
  };

  if (composedPath) {
    for (const node of composedPath) {
      if (node instanceof Element) push(node);
    }
  }

  if (typeof documentRoot.elementsFromPoint === 'function') {
    for (const element of documentRoot.elementsFromPoint(clientX, clientY)) {
      push(element);
    }
  }

  return ordered;
}

export function resolveMediaTargetFromHitElements(
  hitElements: Element[],
  clientX: number,
  clientY: number,
): MediaTarget | null {
  for (const element of hitElements) {
    const media = mediaFromElement(element);
    if (media) return media;
  }

  for (const element of hitElements) {
    const scoped = findMediaUnderPointInScope(element, clientX, clientY);
    if (scoped) return scoped;
  }

  for (const element of hitElements) {
    const background = mediaFromBackgroundImage(element);
    if (background) return background;
  }

  return null;
}

export function resolveMediaTargetAtPoint(
  documentRoot: Document,
  clientX: number,
  clientY: number,
  composedPath?: EventTarget[],
): MediaTarget | null {
  const hitElements = collectHitElements(
    documentRoot,
    clientX,
    clientY,
    composedPath,
  );
  return resolveMediaTargetFromHitElements(hitElements, clientX, clientY);
}

function mediaTargetFromDragData(dataTransfer: DataTransfer | null): MediaTarget | null {
  if (!dataTransfer) return null;

  const read = (type: string): string => {
    try {
      return dataTransfer.getData(type);
    } catch {
      return '';
    }
  };

  const uriCandidate = uriListMediaUrl(read('text/uri-list'));

  const html = read('text/html');
  if (html) {
    try {
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const mediaElement = parsed.querySelector('img,video,audio,picture');
      if (mediaElement) {
        const media = mediaFromElement(mediaElement);
        if (media) return media;
        const nested = mediaElement.querySelector('img,video,audio');
        if (nested) {
          const nestedMedia = mediaFromElement(nested);
          if (nestedMedia) return nestedMedia;
        }
      }
      const href = parsed.querySelector('a[href]')?.getAttribute('href');
      if (isSupportedMediaUrl(href) && looksLikeMediaPath(href)) {
        return { kind: mediaKindFromUrl(href), mediaUrl: href };
      }
    } catch {
      // A page may provide malformed HTML drag data; continue with plain text.
    }
  }

  const plainText = read('text/plain').trim();
  if (
    isSupportedMediaUrl(plainText) &&
    (!html || looksLikeMediaPath(plainText))
  ) {
    return { kind: mediaKindFromUrl(plainText), mediaUrl: plainText };
  }

  // A draggable anchor often exposes its page URL in uri-list. Only use that
  // fallback when the payload looks like a media file (or when no richer
  // representation was supplied); otherwise the page URL must not be saved
  // as an image by accident.
  if (uriCandidate && (!html || looksLikeMediaPath(uriCandidate))) {
    return { kind: mediaKindFromUrl(uriCandidate), mediaUrl: uriCandidate };
  }

  return null;
}

function uriListMediaUrl(value: string): string | undefined {
  for (const line of value.split(/\r?\n/u)) {
    const candidate = line.trim();
    if (!candidate || candidate.startsWith('#') || !isSupportedMediaUrl(candidate)) continue;
    return candidate;
  }
  return undefined;
}

function looksLikeMediaPath(value: string): boolean {
  try {
    const pathname = new URL(value).pathname.toLowerCase();
    return /\.(?:avif|bmp|gif|heic|jpeg?|jxl|png|svg|tiff?|webp|avi|m4v|mkv|mov|mp4|mpeg|webm|wmv|aac|aiff?|flac|m4a|mp3|oga|ogg|opus|wav)(?:$|\.)/u.test(pathname);
  } catch {
    return false;
  }
}

function localFileFromDataTransfer(dataTransfer: DataTransfer | null): File | undefined {
  if (!dataTransfer) return undefined;
  try {
    const file = dataTransfer.files.item(0);
    return file && file.type.startsWith('image/') ? file : undefined;
  } catch {
    return undefined;
  }
}

function mediaKindFromUrl(value: string): MediaTarget['kind'] {
  try {
    const pathname = new URL(value).pathname.toLowerCase();
    if (/\.(?:mp4|m4v|mov|webm|avi|wmv|mkv)(?:$|\.)/u.test(pathname)) {
      return 'video';
    }
    if (/\.(?:aac|aiff?|flac|m4a|mp3|oga|ogg|opus|wav)(?:$|\.)/u.test(pathname)) {
      return 'audio';
    }
  } catch {
    // Fall through to the image default used by browser image drags.
  }
  return 'image';
}

function findMediaInElementTree(root: Element): MediaTarget | null {
  const direct = mediaFromElement(root);
  if (direct) return direct;

  for (const selector of ['img,video,picture,svg image', 'audio'] as const) {
    const candidates = root.querySelectorAll(selector);
    for (const candidate of candidates) {
      const media = mediaFromElement(candidate);
      if (media) return media;
    }
  }

  return mediaFromBackgroundImage(root);
}

const INTERACTIVE_UI_SELECTOR =
  'input, textarea, select, button, [contenteditable="true"], [contenteditable=""], [role="slider"], [role="button"], [role="tab"], [role="textbox"], [role="combobox"], [role="menuitem"]';

const MIN_SAVABLE_MEDIA_RENDER_PX = 28;
const MIN_SAVABLE_MEDIA_NATURAL_PX = 32;

function isDirectMediaElement(element: Element | undefined): boolean {
  if (!element) return false;
  if (
    element instanceof HTMLImageElement ||
    element instanceof HTMLVideoElement ||
    element instanceof HTMLAudioElement ||
    element instanceof HTMLPictureElement
  ) {
    return true;
  }
  return typeof SVGImageElement !== 'undefined' && element instanceof SVGImageElement;
}

function isTinyUiIconElement(element: Element | undefined): boolean {
  if (!(element instanceof HTMLImageElement)) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (rect.width >= MIN_SAVABLE_MEDIA_RENDER_PX || rect.height >= MIN_SAVABLE_MEDIA_RENDER_PX) {
    return false;
  }
  if (
    element.naturalWidth > 0 &&
    element.naturalHeight > 0 &&
    (element.naturalWidth >= MIN_SAVABLE_MEDIA_NATURAL_PX ||
      element.naturalHeight >= MIN_SAVABLE_MEDIA_NATURAL_PX)
  ) {
    return false;
  }
  return true;
}

/**
 * 过滤普通文本选区拖拽、表单/按钮/滑块等 UI 控件拖拽与微小图标误触。
 */
export function isAccidentalNonMediaDrag(
  documentRoot: Document,
  event: DragEvent,
): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const firstNode = path[0] ?? event.target;
  // 拖拽文本节点（常见于框选网页文字后拖动）
  if (firstNode && typeof firstNode === 'object' && 'nodeType' in firstNode && firstNode.nodeType === 3) {
    return true;
  }

  const pathElements = path.filter((node): node is Element => node instanceof Element);
  const primary = pathElements[0] ?? (event.target instanceof Element ? event.target : undefined);
  const directMedia = isDirectMediaElement(primary);

  if (directMedia && isTinyUiIconElement(primary)) {
    return true;
  }

  // 非直接媒体元素上存在活跃文本选区时，优先视为文本拖拽而非媒体拖拽
  if (!directMedia) {
    const selection = documentRoot.defaultView?.getSelection?.();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      return true;
    }

    if (primary && typeof primary.closest === 'function' && primary.closest(INTERACTIVE_UI_SELECTOR)) {
      return true;
    }

    // 检查 DataTransfer：若仅携带普通非 URL 文本且无媒体 HTML，视为文本/UI 拖拽
    if (event.dataTransfer) {
      const read = (type: string): string => {
        try {
          return event.dataTransfer?.getData(type) ?? '';
        } catch {
          return '';
        }
      };
      const plain = read('text/plain').trim();
      const html = read('text/html');
      const uriList = read('text/uri-list').trim();
      if (
        plain &&
        !isSupportedMediaUrl(plain) &&
        !uriList &&
        (!html || !/<(?:img|video|audio|picture)\b/iu.test(html))
      ) {
        return true;
      }
    }
  }

  return false;
}

/** Resolve the actual drag source before coordinate-based fallbacks. */
export function resolveMediaTargetFromDragEvent(
  documentRoot: Document,
  event: DragEvent,
): MediaTarget | null {
  if (isAccidentalNonMediaDrag(documentRoot, event)) {
    return null;
  }
  const path = event.composedPath();
  const pathElements = path.filter((node): node is Element => node instanceof Element);
  const localFile = localFileFromDataTransfer(event.dataTransfer);

  for (const element of pathElements.slice(0, MEDIA_SEARCH_ANCESTOR_LEVELS)) {
    if (element === documentRoot.body || element === documentRoot.documentElement) continue;
    const media = findMediaInElementTree(element);
    if (media) {
      return localFile && isFileUrl(media.mediaUrl)
        ? { ...media, sourceFile: localFile }
        : media;
    }
  }

  const fromData = mediaTargetFromDragData(event.dataTransfer);
  if (fromData) {
    return localFile && isFileUrl(fromData.mediaUrl)
      ? { ...fromData, sourceFile: localFile }
      : fromData;
  }

  if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    const fromPoint = resolveMediaTargetAtPoint(
      documentRoot,
      event.clientX,
      event.clientY,
      path,
    );
    return fromPoint && localFile && isFileUrl(fromPoint.mediaUrl)
      ? { ...fromPoint, sourceFile: localFile }
      : fromPoint;
  }

  return null;
}

export function findMediaElementFromDragEvent(
  documentRoot: Document,
  event: DragEvent,
): HTMLImageElement | HTMLVideoElement | null {
  const pathElements = event.composedPath()
    .filter((node): node is Element => node instanceof Element);
  for (const element of pathElements) {
    if (element instanceof HTMLImageElement || element instanceof HTMLVideoElement) {
      return element;
    }
    const nested = element.querySelector('img,video');
    if (nested instanceof HTMLImageElement || nested instanceof HTMLVideoElement) {
      return nested;
    }
  }
  return findMediaElementAtPoint(
    documentRoot,
    event.clientX,
    event.clientY,
    event.composedPath(),
  );
}

export function findMediaElementAtPoint(
  documentRoot: Document,
  clientX: number,
  clientY: number,
  composedPath?: EventTarget[],
): HTMLImageElement | HTMLVideoElement | null {
  const hitElements = collectHitElements(
    documentRoot,
    clientX,
    clientY,
    composedPath,
  );

  for (const element of hitElements) {
    if (
      (element instanceof HTMLImageElement || element instanceof HTMLVideoElement)
      && mediaFromElement(element)
    ) {
      return element;
    }
  }

  for (const element of hitElements) {
    let scope: Element | null = element;
    for (let level = 0; level < MEDIA_SEARCH_ANCESTOR_LEVELS && scope; level += 1) {
      const image = findLargestElementContainingPoint(
        scope,
        clientX,
        clientY,
        MEDIA_SEARCH_DESCENDANT_DEPTH,
        isImageElement,
      );
      if (image && mediaFromElement(image)) return image;

      const video = findLargestElementContainingPoint(
        scope,
        clientX,
        clientY,
        MEDIA_SEARCH_DESCENDANT_DEPTH,
        isVideoElement,
      );
      if (video && mediaFromElement(video)) return video;

      scope = scope.parentElement;
    }
  }

  return null;
}
