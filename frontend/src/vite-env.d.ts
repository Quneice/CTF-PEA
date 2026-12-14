/// <reference types="vite/client" />

// Wails v2 运行时绑定(window.go.main.App 由 wails 生成)
declare global {
  interface Window {
    go?: {
      main?: {
        App?: {
          BackendAddr: () => Promise<string>;
          BootState: () => Promise<string>;
          BootError: () => Promise<string>;
          SelectDirectory: (title: string, defaultDir: string) => Promise<string>;
          SelectFile: (title: string, defaultDir: string) => Promise<string>;
          BrowserDetect: () => Promise<{ path: string; name: string; source: string }>;
          BrowserLaunch: (url: string) => Promise<{ browserPath: string; profileDir: string; proxyAddr: string; pid: number }>;
        };
      };
    };
  }
}

export {};
