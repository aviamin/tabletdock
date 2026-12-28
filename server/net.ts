import os from 'node:os';

const stripBrackets = (h: string) => h.replace(/^\[|\]$/g, '').toLowerCase();

/** The host part of a Host header or an Origin's host, without the port. */
export function hostName(host: string): string {
  try { return stripBrackets(new URL(`http://${host}`).hostname); } catch { return ''; }
}

export const isLoopbackName = (h: string): boolean => h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
export const isLoopbackAddress = (a: string | undefined): boolean => !!a && isLoopbackName(a.replace(/^::ffff:/, ''));

/** Private, link-local and carrier-grade (Tailscale) IPv4. */
export function isPrivateIp(h: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some(x => Number(x) > 255)) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Hosts TabletDock answers to: this PC, home-network addresses, its own name, .local and Tailscale names. Refusing the
 * rest stops a web page from reaching it by pointing its own domain at this PC (DNS rebinding).
 */
export function allowedHost(h: string, self = os.hostname().toLowerCase()): boolean {
  return isLoopbackName(h) || isPrivateIp(h) || (!!h && h === self) || /^[a-z0-9-]+\.local$/.test(h) || /^[a-z0-9.-]+\.ts\.net$/.test(h);
}

const VIRTUAL = /vethernet|wsl|virtualbox|vmware|hyper-v|docker|loopback|bluetooth|tailscale|zerotier|vpn|tun|tap/i;

/** This PC's home-network addresses, the likeliest one first. */
export function lanAddresses(nets = os.networkInterfaces()): string[] {
  const found: { ip: string; score: number }[] = [];
  for (const [name, list] of Object.entries(nets)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || !isPrivateIp(a.address) || a.address.startsWith('169.254.')) continue;
      found.push({ ip: a.address, score: (VIRTUAL.test(name) ? 10 : 0) + (a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1 : 2) });
    }
  }
  return [...new Set(found.sort((a, b) => a.score - b.score).map(f => f.ip))];
}
