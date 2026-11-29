// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NetworkSettingsPage } from "../../src/renderer/NetworkSettingsPage";
import { OnlineAssetSettingsSection } from "../../src/renderer/OnlineAssetSettingsSection";
import { LocaleProvider } from "../../src/renderer/i18n";
import { ONLINE_LINK_PREFS_KEY, loadOnlineLinkPreferences } from "../../src/renderer/online-link-preferences";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  type NetworkSettingsSnapshot,
  type SerpentNetworkApi,
} from "../../src/shared/network-settings";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  container?.remove();
  container = undefined;
  localStorage.removeItem(ONLINE_LINK_PREFS_KEY);
});

function setNativeInputValue(element: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderNode(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <LocaleProvider initialPreference="zh-CN">
        {node}
      </LocaleProvider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("NetworkSettingsPage & OnlineAssetSettingsSection UI", () => {
  it("keeps NetworkSettingsPage focused on proxy config and tests connection", async () => {
    let state: NetworkSettingsSnapshot = {
      ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
      proxy: { ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.proxy },
      webSecurity: { ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.webSecurity, trustedDomains: ["artstation.com"] },
    };

    const saveProxy = vi.fn<SerpentNetworkApi["saveProxy"]>(async (input) => {
      state = {
        ...state,
        proxy: {
          mode: input.mode,
          protocol: input.protocol,
          host: input.host,
          port: input.port,
          username: input.username ?? "",
          hasPassword: Boolean(input.password) || (state.proxy.hasPassword && !input.clearPassword),
          bypassList: input.bypassList ?? state.proxy.bypassList,
          bypassWebdavSync: Boolean(input.bypassWebdavSync),
        },
      };
      return { ok: true, snapshot: state };
    });

    const testProxy = vi.fn<SerpentNetworkApi["testProxy"]>(async () => ({
      ok: true,
      latencyMs: 42,
      statusCode: 200,
      resolvedProxySummary: "HTTP 127.0.0.1:7890",
    }));

    const api: SerpentNetworkApi = {
      get: async () => state,
      saveProxy,
      testProxy,
      setAllowAnyWebpage: async (allowAnyWebpage) => {
        state = {
          ...state,
          webSecurity: { ...state.webSecurity, allowAnyWebpage },
        };
        return { ok: true, snapshot: state };
      },
      addTrustedDomain: async () => ({ ok: true, snapshot: state }),
      removeTrustedDomain: async () => ({ ok: true, snapshot: state }),
    };

    await renderNode(<NetworkSettingsPage networkApi={api} />);
    expect(container!.textContent).not.toContain("已信任站点");

    const customRadio = Array.from(container!.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
      .find((btn) => btn.textContent === "自定义代理");
    expect(customRadio).toBeDefined();
    await act(async () => {
      customRadio!.click();
    });

    const hostInput = container!.querySelector<HTMLInputElement>('input[aria-label="服务器地址"]');
    const portInput = container!.querySelector<HTMLInputElement>('input[aria-label="端口"]');
    expect(hostInput).toBeTruthy();
    expect(portInput).toBeTruthy();

    await act(async () => {
      setNativeInputValue(hostInput!, "127.0.0.1");
      setNativeInputValue(portInput!, "7890");
    });

    const testBtn = Array.from(container!.querySelectorAll("button"))
      .find((btn) => btn.textContent === "测试连接");
    await act(async () => {
      testBtn!.click();
    });
    expect(testProxy).toHaveBeenCalledTimes(1);
    expect(container!.textContent).toContain("42 ms");

    const saveBtn = Array.from(container!.querySelectorAll("button"))
      .find((btn) => btn.textContent === "保存");
    await act(async () => {
      saveBtn!.click();
    });
    expect(saveProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "custom",
        protocol: "http",
        host: "127.0.0.1",
        port: 7890,
      }),
    );
  });

  it("manages online paste choice and webpage whitelist under Assets settings", async () => {
    let state: NetworkSettingsSnapshot = {
      ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
      proxy: { ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.proxy },
      webSecurity: { ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.webSecurity, trustedDomains: ["artstation.com"] },
    };

    const addTrustedDomain = vi.fn<SerpentNetworkApi["addTrustedDomain"]>(async (domain) => {
      state = {
        ...state,
        webSecurity: {
          ...state.webSecurity,
          trustedDomains: [...state.webSecurity.trustedDomains, domain.toLowerCase()],
        },
      };
      return { ok: true, snapshot: state };
    });

    const removeTrustedDomain = vi.fn<SerpentNetworkApi["removeTrustedDomain"]>(async (domain) => {
      state = {
        ...state,
        webSecurity: {
          ...state.webSecurity,
          trustedDomains: state.webSecurity.trustedDomains.filter((d) => d !== domain),
        },
      };
      return { ok: true, snapshot: state };
    });

    const setAllowAnyWebpage = vi.fn<SerpentNetworkApi["setAllowAnyWebpage"]>(async (allowAnyWebpage) => {
      state = {
        ...state,
        webSecurity: { ...state.webSecurity, allowAnyWebpage },
      };
      return { ok: true, snapshot: state };
    });

    const api: SerpentNetworkApi = {
      get: async () => state,
      saveProxy: async () => ({ ok: true, snapshot: state }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 10,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage,
      addTrustedDomain,
      removeTrustedDomain,
    };

    await renderNode(<OnlineAssetSettingsSection networkApi={api} />);
    expect(container!.textContent).toContain("artstation.com");

    // Enabling allowAnyWebpage opens a danger confirmation dialog first.
    const allowAnySwitch = container!.querySelector<HTMLElement>('[aria-label="允许直接打开任何网页"]')!;
    await act(async () => {
      allowAnySwitch.click();
    });
    expect(setAllowAnyWebpage).not.toHaveBeenCalled();
    const warningDialog = document.body.querySelector('[data-dialog-id="allow-any-webpage-warning-dialog"]');
    expect(warningDialog).not.toBeNull();
    const confirmEnableBtn = Array.from(warningDialog!.querySelectorAll("button"))
      .find((btn) => btn.textContent === "仍然开启")!;
    await act(async () => {
      confirmEnableBtn.click();
    });
    expect(setAllowAnyWebpage).toHaveBeenCalledWith(true);

    const videoRadio = Array.from(container!.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
      .find((btn) => btn.textContent === "直接存为在线视频");
    expect(videoRadio).toBeDefined();
    await act(async () => {
      videoRadio!.click();
    });
    expect(loadOnlineLinkPreferences().pasteBehavior).toBe("video");

    const domainInput = container!.querySelector<HTMLInputElement>('input[aria-label="已信任站点（白名单）"]');
    await act(async () => {
      setNativeInputValue(domainInput!, "bilibili.com");
    });
    const addBtn = Array.from(container!.querySelectorAll("button"))
      .find((btn) => btn.textContent === "添加站点");
    await act(async () => {
      addBtn!.click();
    });
    expect(addTrustedDomain).toHaveBeenCalledWith("bilibili.com");
    expect(container!.textContent).toContain("bilibili.com");

    const removeButtons = Array.from(container!.querySelectorAll("button"))
      .filter((btn) => btn.textContent === "移除");
    expect(removeButtons.length).toBe(2);
    await act(async () => {
      removeButtons[0]!.click();
    });
    expect(removeTrustedDomain).toHaveBeenCalledWith("artstation.com");
  });
});
