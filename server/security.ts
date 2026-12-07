import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

export type SupportedPlatform = 'instagram' | 'tiktok' | 'x';

const PLATFORM_ALLOWLIST: Record<SupportedPlatform, string[]> = {
  instagram: ['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am'],
  tiktok: ['tiktok.com', 'www.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com', 'lite.tiktok.com'],
  x: [
    'x.com',
    'www.x.com',
    'mobile.x.com',
    'twitter.com',
    'www.twitter.com',
    'mobile.twitter.com',
    'fxtwitter.com',
    'vxtwitter.com',
    'fixupx.com',
    't.co',
  ],
};

export function validateSocialMediaUrl(
  rawUrl: string
): { valid: true; url: URL; platform: SupportedPlatform } | { valid: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Link inválido.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Apenas links HTTP/HTTPS são permitidos.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host)) {
    return { valid: false, reason: 'Endereços IP diretos não são permitidos.' };
  }

  for (const [platform, hosts] of Object.entries(PLATFORM_ALLOWLIST) as [SupportedPlatform, string[]][]) {
    if (hosts.includes(host)) {
      parsed.protocol = 'https:';
      return { valid: true, url: parsed, platform };
    }
  }

  return {
    valid: false,
    reason: 'Plataforma não suportada. Use apenas links do Instagram, TikTok ou X (Twitter).',
  };
}

function isPrivateIp(ip: string): boolean {
  if (ip === '::1' || ip === '127.0.0.1' || ip === '0.0.0.0') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const ipv4Match = ip.match(/^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i);
  if (!ipv4Match) return false;
  const [, a, b] = ipv4Match.map(Number);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Protocolo de mídia inválido.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Host interno bloqueado.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Endereço IP privado bloqueado.');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((entry) => isPrivateIp(entry.address))) {
    throw new Error('Destino de rede privada bloqueado.');
  }
  return parsed;
}

export function resolveSafeTempPath(baseDir: string, filename: string): string {
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const resolved = path.resolve(baseDir, safeName);
  const normalizedBase = path.resolve(baseDir) + path.sep;
  if (!resolved.startsWith(normalizedBase)) {
    throw new Error('Caminho de arquivo inválido.');
  }
  return resolved;
}
