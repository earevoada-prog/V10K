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

export async function selectCommunityTarget(target: string) {
  return apiFetch<DashboardState>('/api/community/select', {
    method: 'POST',
    body: JSON.stringify({ target }),
  });
}

export async function selectChannelTarget(target: string) {
  return apiFetch<DashboardState>('/api/channel/select', {
    method: 'POST',
    body: JSON.stringify({ target }),
  });
}

export async function testChannelSend() {
  return apiFetch<DashboardState>('/api/channel/test', {
    method: 'POST',
  });
}

export async function deleteSavedChannel(jid: string) {
  return apiFetch<DashboardState>(`/api/channels/${encodeURIComponent(jid)}`, {
    method: 'DELETE',
  });
}

export async function clearStickerHistory() {
  return apiFetch<DashboardState>('/api/history/clear', {
    method: 'POST',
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

export async function addGroup(jid: string, name: string) {
  return apiFetch<DashboardState>('/api/groups', {
    method: 'POST',
    body: JSON.stringify({ jid, name }),
  });
}

export async function deleteGroup(jid: string) {
  return apiFetch<DashboardState>(`/api/groups/${encodeURIComponent(jid)}`, {
    method: 'DELETE',
  });
}

export async function createPrivateCode(maxUsers: number, customCode?: string) {
  return apiFetch<DashboardState>('/api/private/codes', {
    method: 'POST',
    body: JSON.stringify({ maxUsers, customCode: customCode || undefined }),
  });
}

export async function updatePrivateCode(
  code: string,
  patch: { active?: boolean; maxUsers?: number }
) {
  return apiFetch<DashboardState>(`/api/private/codes/${encodeURIComponent(code)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deletePrivateCode(code: string) {
  return apiFetch<DashboardState>(`/api/private/codes/${encodeURIComponent(code)}`, {
    method: 'DELETE',
  });
}

export async function addPrivateUser(phone: string, name?: string) {
  return apiFetch<DashboardState>('/api/private/users', {
    method: 'POST',
    body: JSON.stringify({ phone, name: name || undefined }),
  });
}

export async function updatePrivateUser(
  id: string,
  patch: { enabled?: boolean; name?: string }
) {
  return apiFetch<DashboardState>(`/api/private/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deletePrivateUser(id: string) {
  return apiFetch<DashboardState>(`/api/private/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

