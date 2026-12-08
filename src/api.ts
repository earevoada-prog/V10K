import type { BotConfig, DashboardState } from './types';

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro na requisição (${res.status})`);
  }
  return data as T;
}

export async function fetchDashboardState() {
  return apiFetch<DashboardState>('/api/state');
}

export async function connectWhatsApp(phoneNumber?: string) {
  return apiFetch<DashboardState>('/api/bot/connect', {
    method: 'POST',
    body: JSON.stringify({ phoneNumber: phoneNumber || undefined }),
  });
}

export async function disconnectWhatsApp() {
  return apiFetch<DashboardState>('/api/bot/disconnect', { method: 'POST' });
}

export async function logoutWhatsApp() {
  return apiFetch<DashboardState>('/api/bot/logout', { method: 'POST' });
}

export async function pingWhatsAppHealth() {
  return apiFetch<DashboardState>('/api/bot/ping-health', { method: 'POST' });
}

export async function syncWhatsAppGroups() {
  return apiFetch<DashboardState>('/api/bot/sync-groups', { method: 'POST' });
}

export async function exportSessionBackup() {
  return apiFetch<{ sessionB64: string }>('/api/bot/session-backup');
}

export async function restoreSessionBackup(sessionB64: string) {
  return apiFetch<DashboardState>('/api/bot/session-restore', {
    method: 'POST',
    body: JSON.stringify({ sessionB64 }),
  });
}

export async function updateBotConfig(patch: Partial<BotConfig>) {
  return apiFetch<DashboardState>('/api/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function syncGroupByLink(inviteLink: string) {
  return apiFetch<DashboardState>('/api/bot/sync-group-link', {
    method: 'POST',
    body: JSON.stringify({ inviteLink }),
  });
}

export async function clearTargetGroup() {
  return apiFetch<DashboardState>('/api/bot/target-group', {
    method: 'DELETE',
  });
}

export async function updateGroup(
  jid: string,
  patch: { enabled?: boolean; welcomeEnabled?: boolean; name?: string }
) {
  return apiFetch<DashboardState>(`/api/groups/${encodeURIComponent(jid)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteGroup(jid: string) {
  return apiFetch<DashboardState>(`/api/groups/${encodeURIComponent(jid)}`, {
    method: 'DELETE',
  });
}
