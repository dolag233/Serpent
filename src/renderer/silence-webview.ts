export interface ElectronWebviewCaptureImage {
  isEmpty?: () => boolean;
  toDataURL?: () => string;
  toJPEG?: (quality: number) => Uint8Array;
  toPNG?: () => Uint8Array;
}

export interface ElectronWebviewLifecycleHandle extends HTMLElement {
  canGoBack?: () => boolean;
  canGoForward?: () => boolean;
  goBack?: () => void;
  goForward?: () => void;
  reload?: () => void;
  stop?: () => void;
  setAudioMuted?: (muted: boolean) => void;
  loadURL?: (url: string) => Promise<void> | void;
  getTitle?: () => string;
  getURL?: () => string;
  getWebContentsId?: () => number;
  capturePage?: () => Promise<ElectronWebviewCaptureImage>;
  executeJavaScript?: (code: string, userGesture?: boolean) => Promise<unknown>;
}

/**
 * Mutes, stops loading, pauses HTML media elements, and unloads the guest
 * document to `about:blank` before Electron detaches `<webview>` from the DOM,
 * preventing orphaned guest audio playback after closing the viewer.
 */
export function silenceElectronWebview(node: ElectronWebviewLifecycleHandle | null): void {
  if (!node) return;
  try {
    node.setAudioMuted?.(true);
  } catch {
    // Ignore unready or already destroyed webview.
  }
  try {
    node.stop?.();
  } catch {
    // Ignore unready or already destroyed webview.
  }
  try {
    void node
      .executeJavaScript?.(
        "document.querySelectorAll('video,audio').forEach((el)=>{try{el.pause();el.muted=true;el.removeAttribute('src');el.load();}catch{}})",
        true,
      )
      ?.catch(() => undefined);
  } catch {
    // Ignore unready or already destroyed webview.
  }
  try {
    if (typeof node.loadURL === 'function') {
      void Promise.resolve(node.loadURL('about:blank')).catch(() => undefined);
    } else {
      node.setAttribute('src', 'about:blank');
    }
  } catch {
    // Ignore unready or already destroyed webview.
  }
}
