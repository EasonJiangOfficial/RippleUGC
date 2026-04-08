/**
 * Rotating proxy support for Instagram scraping.
 *
 * Supports two modes:
 * 1. Single proxy: SCRAPE_PROXY_URL=http://user:pass@proxy:port
 * 2. Multiple proxies: SCRAPE_PROXY_URLS=http://p1:port,http://p2:port,http://p3:port
 *
 * Compatible with most residential proxy providers:
 * - Bright Data: http://user-zone-residential:pass@brd.superproxy.io:22225
 * - Smartproxy: http://user:pass@gate.smartproxy.com:10001
 * - IPRoyal: http://user:pass@geo.iproyal.com:12321
 * - Any HTTPS/SOCKS5 proxy
 */
import { HttpsProxyAgent } from "https-proxy-agent";
import type { AxiosRequestConfig } from "axios";

let proxyList: string[] = [];
let proxyIndex = 0;

function loadProxies(): string[] {
  if (proxyList.length > 0) return proxyList;

  const single = process.env.SCRAPE_PROXY_URL;
  const multi = process.env.SCRAPE_PROXY_URLS;

  if (multi) {
    proxyList = multi.split(",").map((p) => p.trim()).filter(Boolean);
  } else if (single) {
    proxyList = [single.trim()];
  }

  if (proxyList.length > 0) {
    console.log(`[proxy] Loaded ${proxyList.length} proxy(ies) for scraping`);
  }

  return proxyList;
}

/**
 * Get axios config with a rotating proxy agent.
 * Returns empty object if no proxies are configured (direct connection).
 */
export function getProxyConfig(): Pick<AxiosRequestConfig, "httpsAgent" | "httpAgent"> {
  const proxies = loadProxies();
  if (proxies.length === 0) return {};

  const proxyUrl = proxies[proxyIndex % proxies.length];
  proxyIndex++;

  const agent = new HttpsProxyAgent(proxyUrl);

  return {
    httpsAgent: agent,
    httpAgent: agent,
  };
}

/**
 * Check if proxies are configured.
 */
export function hasProxy(): boolean {
  return loadProxies().length > 0;
}
