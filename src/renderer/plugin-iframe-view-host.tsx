import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  buildPluginUiThemeHostMessage,
  PLUGIN_UI_THEME_TOKEN_NAMES,
  type PluginThemePackage,
} from '../plugins/plugin-themes';
import type { SerpentShellApi } from '../shared/external-url';
import type { SerpentPluginManagerApi } from '../shared/plugin-manager-api';
import {
  isTrustedPluginUiMessage,
  parsePluginUiIframeMessage,
  PLUGIN_UI_VIEW_SCOPES,
  PLUGIN_UI_VIEW_TYPES,
  type PluginUiViewScope,
  type PluginUiViewType,
} from '../shared/plugin-ui-protocol';
import { useT } from './i18n';
import { useTheme } from './theme';
import { useShellLayout } from './ui/use-shell-layout';
import { pluginUiIframeReadyMatches, shouldIgnoreInitialFrameLoad } from './plugin-ui-dialog-session';
import { clearDirtyPluginView, setDirtyPluginView } from './plugin-unsaved-guard';
import { PluginSurfaceErrorBoundary } from './PluginSurfaceErrorBoundary';

/* ------------------------------------------------------------------ *
 * Lifecycle state machine (pure, unit-tested)
 * ------------------------------------------------------------------ */

export type PluginViewLifecycleState =
  | 'loading'   // initial document load, awaiting plugin-ui.ready
  | 'ready'     // plugin confirmed the view; theme/state flow without reload
  | 'reloading' // ready document reloaded (user refresh/navigation)
  | 'crashed'   // iframe failed to load; retry re-enters loading
  | 'disposed'; // host unmounted the view

export const PLUGIN_IFRAME_LOAD_TIMEOUT_MS = 15_000;

export type PluginViewLifecycleEvent =
  | { readonly type: 'frame-load' }
  | { readonly type: 'frame-error' }
  | { readonly type: 'load-timeout' }
  | { readonly type: 'plugin-ready' }
  | { readonly type: 'dispose' };

/**
 * Deterministic lifecycle transitions for a host-managed plugin view.
 * `plugin-ready` is only accepted while loading/reloading — a ready message
 * arriving after a crash is ignored (it can only come from a stale document).
 */
export function nextPluginViewState(
  prev: PluginViewLifecycleState,
  event: PluginViewLifecycleEvent,
): PluginViewLifecycleState {
  if (prev === 'disposed') return 'disposed';
  switch (event.type) {
    case 'frame-load':
      return prev === 'ready' || prev === 'reloading' ? 'reloading' : 'loading';
    case 'frame-error':
      return 'crashed';
    case 'load-timeout':
      return prev === 'loading' || prev === 'reloading' ? 'crashed' : prev;
    case 'plugin-ready':
      return prev === 'loading' || prev === 'reloading' ? 'ready' : prev;
    case 'dispose':
      return 'disposed';
  }
}

/* ------------------------------------------------------------------ *
 * Descriptors
 * ------------------------------------------------------------------ */

export type PluginIframeViewDescriptor = {
  id: string;
  pluginId: string;
  pluginInstanceId: string;
  title: string;
  titleLocales?: {
    'zh-CN'?: string;
    en?: string;
  };
  url: string;
  /** Optional monochrome icon name (Icons.tsx) or SVG/image URL for sidebar views. */
  icon?: string;
  /** Optional subtle pending count badge shown on sidebar view entries. */
  pendingCount?: number;
  themePackage?: PluginThemePackage;
  /** View contract metadata: which surface hosts this frame, at which scope. */
  viewType: PluginUiViewType;
  scope: PluginUiViewScope;
};

export function resolvePluginViewTitle(
  view: Pick<PluginIframeViewDescriptor, 'title' | 'titleLocales'>,
  locale: string,
): string {
  const localized = locale.startsWith('zh')
    ? view.titleLocales?.['zh-CN']
    : view.titleLocales?.en;
  return localized ?? view.titleLocales?.en ?? view.title;
}

export function buildPluginIframeViewDescriptors<
  T extends {
    id: string;
    pluginId: string;
    pluginInstanceId: string;
    title: string;
    url?: string;
    themePackage?: PluginThemePackage;
  },
>(
  contributions: readonly T[],
  viewType: PluginUiViewType,
  scope: PluginUiViewScope,
): Array<T & { url: string; viewType: PluginUiViewType; scope: PluginUiViewScope }> {
  return contributions
    .filter((contribution): contribution is T & { url: string } => contribution.url !== undefined)
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((contribution) => ({ ...contribution, viewType, scope }));
}

/* ------------------------------------------------------------------ *
 * Host
 * ------------------------------------------------------------------ */

const EXTRA_SHELL_THEME_TOKENS = [
  '--ui-content-inverse',
  '--ui-surface-hover',
  '--ui-surface-pressed',
  '--ui-surface-selected',
  '--ui-border-subtle',
  '--island-canvas',
  '--island-side',
  '--island-hairline',
  '--island-border',
  '--island-hover-wash',
  '--island-pressed-wash',
  '--island-select',
  '--island-accent-loud',
] as const;

function readThemeTokens(shellLayout?: string): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const rootStyles = getComputedStyle(document.documentElement);
  const shellEl = document.querySelector('.app-shell');
  const shellStyles = shellEl ? getComputedStyle(shellEl) : null;
  const tokens: Record<string, string> = {};
  for (const name of [...PLUGIN_UI_THEME_TOKEN_NAMES, ...EXTRA_SHELL_THEME_TOKENS]) {
    const val = (shellStyles?.getPropertyValue(name) || rootStyles.getPropertyValue(name) || '').trim();
    if (val.length > 0) {
      tokens[name] = val;
    }
  }
  const activeLayout = shellLayout ?? shellEl?.getAttribute('data-shell-layout') ?? undefined;
  if (activeLayout === 'islands' || activeLayout === 'classic') {
    tokens['--ui-shell-layout'] = activeLayout;
  }
  return tokens;
}

function postToPluginIframe(
  frame: HTMLIFrameElement | null,
  message: Parameters<Window['postMessage']>[0],
): void {
  frame?.contentWindow?.postMessage(message, '*');
}

function postPluginThemeToIframe(
  frame: HTMLIFrameElement | null,
  input: {
    view: Pick<PluginIframeViewDescriptor, 'id' | 'pluginInstanceId' | 'themePackage'>;
    resolvedTheme: 'light' | 'dark';
    revision: number;
    shellLayout?: string;
  },
): void {
  postToPluginIframe(frame, buildPluginUiThemeHostMessage({
    contributionId: input.view.id,
    instanceId: input.view.pluginInstanceId,
    resolvedTheme: input.resolvedTheme,
    revision: input.revision,
    hostTokens: readThemeTokens(input.shellLayout),
    themePackage: input.view.themePackage,
  }));
}

/**
 * Host-managed plugin view frame (Serpent-ex46.7).
 *
 * Lifecycle contract: the Host announces mount on document load, the plugin
 * confirms with `plugin-ui.ready` (with optional viewType/scope check), and
 * light/dark changes flow over `theme-changed` without reloading. Frames are
 * keyed by (contribution, scope, library) so global and library instances are
 * isolated — switching libraries rebuilds the frame. Loading/reloading show
 * a placeholder overlay so the surface never blinks blank; crashes surface a
 * retry affordance and dispose cleans up listeners and notifies the plugin.
 */
type PluginIframeViewHostProps = {
  view: PluginIframeViewDescriptor;
  pluginApi: SerpentPluginManagerApi | undefined;
  libraryId: string | undefined;
  className?: string;
  title?: string;
  /** Host-side view context (selection, filters, …) announced on mount and pushed on change. */
  state?: unknown;
  /**
   * Dialog-only (Serpent-a3de58): payload handed to the frame right after the
   * ready handshake, and completion sink for `plugin-ui.dialog-complete`.
   */
  initialPayload?: unknown;
  onDialogComplete?: (result: unknown | null) => void;
  onDialogContentSize?: (size: { width: number; height: number }) => void;
  /** Increment to ask a ready dialog iframe to submit its current form. */
  dialogSubmitNonce?: number;
  /** View reports dynamic content height via `plugin-ui.view-content-size`. */
  onContentHeightChange?: (height: number) => void;
  /** Override iframe load timeout in ms (defaults to PLUGIN_IFRAME_LOAD_TIMEOUT_MS). */
  loadTimeoutMs?: number;
};

export function PluginIframeViewHost(props: PluginIframeViewHostProps): ReactNode {
  const t = useT();
  const { view, libraryId } = props;
  const key = JSON.stringify([view.pluginId, view.pluginInstanceId, view.id, view.viewType,
    view.scope, view.scope === 'library' ? libraryId : null, view.url]);
  return (
    <PluginSurfaceErrorBoundary
      fallbackMessage={t('plugin.surfaceCrashed')}
      pluginId={view.pluginId}
      retryLabel={t('common.retry')}
    >
      <PluginIframeViewSession key={key} {...props} />
    </PluginSurfaceErrorBoundary>
  );
}

function PluginIframeViewSession({
  view,
  pluginApi,
  libraryId,
  className,
  title,
  state,
  initialPayload,
  onDialogComplete,
  onDialogContentSize,
  dialogSubmitNonce,
  onContentHeightChange,
  loadTimeoutMs = PLUGIN_IFRAME_LOAD_TIMEOUT_MS,
}: PluginIframeViewHostProps): ReactNode {
  const t = useT();
  const { resolved, themeRevision } = useTheme();
  const shellLayout = useShellLayout();
  const effectiveThemeRevision = themeRevision * 2 + (shellLayout === 'islands' ? 1 : 0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(false);
  const mountedRef = useRef(false);
  const announcedStateRef = useRef<unknown>(undefined);
  const deliveredSubmitNonce = useRef(0);
  const lifecycleRef = useRef<PluginViewLifecycleState>('loading');
  const loadCountRef = useRef(0);
  const [lifecycle, setLifecycleState] = useState<PluginViewLifecycleState>('loading');
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const pendingSaveResolversRef = useRef(new Map<string, (ok: boolean) => void>());
  const dirtyViewKey = `${view.id}::${view.pluginInstanceId}`;
  const stateAssetId =
    state !== null && typeof state === 'object' && 'assetId' in state && typeof (state as { assetId?: unknown }).assetId === 'string'
      ? (state as { assetId: string }).assetId
      : undefined;

  const requestSave = useCallback((): Promise<boolean> => {
    const frame = frameRef.current;
    if (!frame || !readyRef.current) return Promise.resolve(false);
    const requestId = `save-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        pendingSaveResolversRef.current.delete(requestId);
        resolve(false);
      }, 15_000);
      pendingSaveResolversRef.current.set(requestId, (ok) => {
        window.clearTimeout(timer);
        resolve(ok);
      });
      postToPluginIframe(frame, {
        type: 'plugin-ui.request-save',
        requestId,
      });
    });
  }, []);

  const transition = useCallback((event: PluginViewLifecycleEvent) => {
    if (event.type === 'load-timeout') {
      setLoadTimedOut(true);
    } else if (event.type === 'frame-load' || event.type === 'plugin-ready' || event.type === 'frame-error') {
      setLoadTimedOut(false);
    }
    lifecycleRef.current = nextPluginViewState(lifecycleRef.current, event);
    setLifecycleState(lifecycleRef.current);
  }, []);

  // Guard against unresponsive or hung plugin view frames that never complete
  // the plugin-ui.ready handshake.
  useEffect(() => {
    if (lifecycle !== 'loading' && lifecycle !== 'reloading') return;
    if (loadTimeoutMs <= 0) return;
    const timer = window.setTimeout(() => {
      if (lifecycleRef.current === 'loading' || lifecycleRef.current === 'reloading') {
        transition({ type: 'load-timeout' });
      }
    }, loadTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [lifecycle, loadTimeoutMs, transition]);

  useEffect(() => {
    if (dialogSubmitNonce === undefined || dialogSubmitNonce <= deliveredSubmitNonce.current) return;
    if (lifecycle !== 'ready') return;
    deliveredSubmitNonce.current = dialogSubmitNonce;
    postToPluginIframe(frameRef.current, {
      type: 'plugin-ui.dialog-request-submit',
      contributionId: view.id,
      instanceId: view.pluginInstanceId,
    });
  }, [dialogSubmitNonce, lifecycle, view]);

  // Announce mount once the document loaded, unless the plugin already
  // confirmed ready (then the mount is announced immediately).
  const announceMounted = useCallback((force = false) => {
    if (mountedRef.current && !force) return;
    mountedRef.current = true;
    announcedStateRef.current = state;
    postToPluginIframe(frameRef.current, {
      type: 'plugin-ui.view-mounted',
      contributionId: view.id,
      instanceId: view.pluginInstanceId,
      viewType: view.viewType,
      scope: view.scope,
      ...(view.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
      ...(state !== undefined ? { state } : {}),
    });
  }, [libraryId, state, view]);

  // Theme changes propagate over the wire without reloading the document.
  useEffect(() => {
    if (!readyRef.current) return;
    postPluginThemeToIframe(frameRef.current, {
      view,
      resolvedTheme: resolved,
      revision: effectiveThemeRevision,
      shellLayout,
    });
  }, [effectiveThemeRevision, resolved, shellLayout, view]);

  const announceStateChange = useCallback((force = false) => {
    if (!readyRef.current || !mountedRef.current) return;
    if (!force && Object.is(announcedStateRef.current, state)) return;
    announcedStateRef.current = state;
    postToPluginIframe(frameRef.current, {
      type: 'plugin-ui.view-state-changed',
      contributionId: view.id,
      instanceId: view.pluginInstanceId,
      state,
    });
  }, [state, view]);

  // Host view context changes push state without a reload.
  useEffect(() => {
    announceStateChange();
  }, [announceStateChange]);

  // Debounced resize notifications via requestAnimationFrame.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!readyRef.current || !mountedRef.current) return;
        const rect = entry.contentRect;
        postToPluginIframe(frameRef.current, {
          type: 'plugin-ui.view-resized',
          contributionId: view.id,
          instanceId: view.pluginInstanceId,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      });
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [view]);

  const receiveMessage = useEffectEvent((event: MessageEvent<unknown>) => {
    const pluginOrigin = `serpent-plugin://${view.pluginId}`;
    const frame = frameRef.current;
    if (frame === null || event.source !== frame.contentWindow) return;
    if (!isTrustedPluginUiMessage({
      origin: event.origin,
      source: event.source,
      expectedOrigin: 'null',
      expectedPluginOrigin: pluginOrigin,
      expectedSource: frame.contentWindow,
    })) return;
    let message;
    try {
      message = parsePluginUiIframeMessage(event.data);
    } catch {
      return;
    }
    if (message.type === 'plugin-ui.ready') {
      if (!pluginUiIframeReadyMatches(view, message)) {
        console.warn('plugin-ui.ready-mismatch', {
          expectedContributionId: view.id,
          expectedInstanceId: view.pluginInstanceId,
          receivedContributionId: message.contributionId,
          receivedInstanceId: message.instanceId,
        });
        return;
      }
      const needsStateSnapshot = lifecycleRef.current !== 'ready' && mountedRef.current && state !== undefined;
      readyRef.current = true;
      transition({ type: 'plugin-ready' });
      announceMounted(true);
      announceStateChange(needsStateSnapshot);
      postPluginThemeToIframe(frame, {
        view,
        resolvedTheme: resolved,
        revision: effectiveThemeRevision,
        shellLayout,
      });
      if (view.viewType === 'dialog') {
        postToPluginIframe(frame, {
          type: 'plugin-ui.dialog-payload',
          contributionId: view.id,
          instanceId: view.pluginInstanceId,
          payload: initialPayload ?? null,
        });
      }
      return;
    }
    if (view.viewType === 'dialog' && message.type === 'plugin-ui.dialog-content-size') {
      onDialogContentSize?.(message);
      return;
    }
    if (message.type === 'plugin-ui.view-content-size') {
      onContentHeightChange?.(message.height);
      return;
    }
    if (view.viewType === 'dialog' && onDialogComplete !== undefined) {
      if (message.type === 'plugin-ui.dialog-complete') {
        onDialogComplete(message.result ?? null);
        return;
      }
      if (message.type === 'plugin-ui.dialog-cancelled') {
        onDialogComplete(null);
        return;
      }
    }
    if (message.type === 'plugin-ui.dirty-state') {
      if (message.dirty) {
        setDirtyPluginView({
          key: dirtyViewKey,
          contributionId: view.id,
          pluginInstanceId: view.pluginInstanceId,
          viewType: view.viewType,
          assetId: stateAssetId,
          label: message.label ?? resolvePluginViewTitle(view, navigator.language || 'zh-CN'),
          requestSave,
        });
      } else {
        clearDirtyPluginView(dirtyViewKey);
      }
      return;
    }
    if (message.type === 'plugin-ui.save-result') {
      const resolver = pendingSaveResolversRef.current.get(message.requestId);
      if (resolver) {
        pendingSaveResolversRef.current.delete(message.requestId);
        resolver(message.ok);
      }
      return;
    }
    if (message.type === 'plugin-ui.toggle-side-panels') {
      window.dispatchEvent(new CustomEvent('serpent:plugin-toggle-side-panels'));
      return;
    }
    if (message.type === 'plugin-ui.open-plugin-settings') {
      window.dispatchEvent(
        new CustomEvent('serpent:plugin-open-settings', {
          detail: { pluginId: message.pluginId || view.pluginId },
        }),
      );
      return;
    }
    if (message.type === 'plugin-ui.copy-image-clipboard') {
      const shell = (window as Window & { serpent?: { shell?: SerpentShellApi } }).serpent?.shell;
      void shell?.writeClipboardImageDataUrl?.(message.dataUrl);
      return;
    }
    if (message.type === 'plugin-ui.write-text-clipboard') {
      const shell = (window as Window & { serpent?: { shell?: SerpentShellApi } }).serpent?.shell;
      void shell?.writeClipboardText?.(message.text);
      return;
    }
    if (!readyRef.current || pluginApi === undefined || libraryId === undefined) return;
    if (message.type === 'plugin-ui.invoke-command') {
      void pluginApi.runPluginCommand({
        type: 'plugin-manager.run-command',
        libraryId,
        pluginId: view.pluginId,
        commandId: message.commandId,
        ...message.context,
        ...(message.input === undefined ? {} : { input: message.input }),
      }).then((result) => {
        postToPluginIframe(frame, {
          type: 'plugin-ui.command-result',
          requestId: message.requestId,
          ok: result.ok,
          ...(result.ok && 'data' in result && result.data !== undefined ? { data: result.data } : {}),
          ...(result.ok ? {} : { errorCode: result.code }),
        });
      }).catch(() => {
        postToPluginIframe(frame, {
          type: 'plugin-ui.command-result',
          requestId: message.requestId,
          ok: false,
          errorCode: 'operation-failed',
        });
      });
      return;
    }
    if (message.type === 'plugin-ui.storage.get' || message.type === 'plugin-ui.storage.set') {
      const storageRequest = message.type === 'plugin-ui.storage.get'
        ? {
          type: 'plugin-manager.ui-storage-get' as const,
          libraryId,
          pluginId: view.pluginId,
          pluginInstanceId: view.pluginInstanceId,
          key: message.key,
        }
        : {
          type: 'plugin-manager.ui-storage-set' as const,
          libraryId,
          pluginId: view.pluginId,
          pluginInstanceId: view.pluginInstanceId,
          key: message.key,
          value: message.value,
        };
      void pluginApi.request(storageRequest).then((result) => {
        const value = 'value' in result && result.value !== undefined ? result.value : null;
        postToPluginIframe(frame, {
          type: 'plugin-ui.storage.result',
          requestId: message.requestId,
          ok: result.ok,
          ...(result.ok && message.type === 'plugin-ui.storage.get' ? { value } : {}),
          ...(result.ok ? {} : { errorCode: result.failureCode ?? result.code }),
        });
      }).catch(() => {
        postToPluginIframe(frame, {
          type: 'plugin-ui.storage.result',
          requestId: message.requestId,
          ok: false,
          errorCode: 'operation-failed',
        });
      });
      return;
    }
    if (
      message.type === 'plugin-ui.document.read'
      || message.type === 'plugin-ui.document.write'
      || message.type === 'plugin-ui.document.delete'
      || message.type === 'plugin-ui.document.list'
      || message.type === 'plugin-ui.asset-data.get'
      || message.type === 'plugin-ui.asset-data.set'
      || message.type === 'plugin-ui.asset-data.delete'
      || message.type === 'plugin-ui.asset-data.list'
    ) {
      const ipcRequest = (() => {
        switch (message.type) {
          case 'plugin-ui.document.read':
            return {
              type: 'plugin-manager.ui-document-read' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              documentId: message.documentId,
              ...(message.scope === undefined ? {} : { scope: message.scope }),
            };
          case 'plugin-ui.document.write':
            return {
              type: 'plugin-manager.ui-document-write' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              documentId: message.documentId,
              value: message.value,
              ...(message.scope === undefined ? {} : { scope: message.scope }),
            };
          case 'plugin-ui.document.delete':
            return {
              type: 'plugin-manager.ui-document-delete' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              documentId: message.documentId,
              ...(message.scope === undefined ? {} : { scope: message.scope }),
            };
          case 'plugin-ui.document.list':
            return {
              type: 'plugin-manager.ui-document-list' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              ...(message.scope === undefined ? {} : { scope: message.scope }),
            };
          case 'plugin-ui.asset-data.get':
            return {
              type: 'plugin-manager.ui-asset-data-get' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              assetId: message.assetId,
              key: message.key,
            };
          case 'plugin-ui.asset-data.set':
            return {
              type: 'plugin-manager.ui-asset-data-set' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              assetId: message.assetId,
              key: message.key,
              value: message.value,
            };
          case 'plugin-ui.asset-data.delete':
            return {
              type: 'plugin-manager.ui-asset-data-delete' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              assetId: message.assetId,
              key: message.key,
            };
          case 'plugin-ui.asset-data.list':
            return {
              type: 'plugin-manager.ui-asset-data-list' as const,
              libraryId,
              pluginId: view.pluginId,
              pluginInstanceId: view.pluginInstanceId,
              assetId: message.assetId,
            };
        }
      })();
      void pluginApi.request(ipcRequest).then((result) => {
        postToPluginIframe(frame, {
          type: 'plugin-ui.storage.result',
          requestId: message.requestId,
          ok: result.ok,
          ...(result.ok && 'value' in result ? { value: result.value ?? null } : {}),
          ...(result.ok && 'deleted' in result ? { deleted: result.deleted } : {}),
          ...(result.ok && 'keys' in result ? { keys: result.keys } : {}),
          ...(result.ok && 'documents' in result ? { documents: result.documents } : {}),
          ...(result.ok ? {} : { errorCode: result.failureCode ?? result.code }),
        });
      }).catch(() => {
        postToPluginIframe(frame, {
          type: 'plugin-ui.storage.result',
          requestId: message.requestId,
          ok: false,
          errorCode: 'operation-failed',
        });
      });
    }
  });

  const { id: contributionId, pluginInstanceId } = view;
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const pendingSaveResolvers = pendingSaveResolversRef.current;
    const onMessage = (event: MessageEvent<unknown>) => receiveMessage(event);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      clearDirtyPluginView(dirtyViewKey);
      for (const resolve of pendingSaveResolvers.values()) {
        resolve(false);
      }
      pendingSaveResolvers.clear();
      // Deterministic disposal: notify the plugin and reset the handshake.
      if (readyRef.current || mountedRef.current) {
        postToPluginIframe(frame, {
          type: 'plugin-ui.view-unmounted',
          contributionId,
          instanceId: pluginInstanceId,
        });
      }
      readyRef.current = false;
      mountedRef.current = false;
    };
  }, [contributionId, dirtyViewKey, pluginInstanceId]);

  const showPlaceholder = lifecycle === 'loading' || lifecycle === 'reloading';
  const crashed = lifecycle === 'crashed';

  return (
    <div className="plugin-view-host" ref={containerRef}>
      <iframe
        className={className}
        onError={() => transition({ type: 'frame-error' })}
        onLoad={() => {
          loadCountRef.current += 1;
          if (shouldIgnoreInitialFrameLoad({
            ready: readyRef.current,
            loadCount: loadCountRef.current,
          })) {
            return;
          }
          transition({ type: 'frame-load' });
          // A fresh document (initial load or user reload) needs its own mount
          // announcement; the guard only suppresses re-announcing the same
          // document when ready arrived before the load event.
          mountedRef.current = false;
          announceMounted();
        }}
        ref={frameRef}
        sandbox="allow-scripts"
        src={view.url}
        title={title ?? view.title}
      />
      {showPlaceholder ? (
        <div aria-hidden="true" className="plugin-view-host-placeholder">
          <span className="plugin-view-host-spinner" />
          <span>{t('common.loading')}</span>
        </div>
      ) : null}
      {crashed ? (
        <div className="plugin-view-host-crashed" role="alert">
          <span>{loadTimedOut ? t('plugin.viewLoadTimedOut') : t('plugin.viewLoadFailed')}</span>
          <button
            onClick={() => {
              const frame = frameRef.current;
              if (frame === null) return;
              readyRef.current = false;
              mountedRef.current = false;
              transition({ type: 'frame-load' });
              // Bump the URL so the sandboxed document reloads (self-assigning
              // src is a no-op and is flagged by the linter).
              const separator = frame.src.includes('?') ? '&' : '?';
              frame.src = `${frame.src}${separator}retry=${Date.now()}`;
            }}
            type="button"
          >
            {t('common.retry')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Guard so the enum values stay in sync with the schema. */
export function isPluginUiViewType(value: string): value is PluginUiViewType {
  return (PLUGIN_UI_VIEW_TYPES as readonly string[]).includes(value);
}

export function isPluginUiViewScope(value: string): value is PluginUiViewScope {
  return (PLUGIN_UI_VIEW_SCOPES as readonly string[]).includes(value);
}
