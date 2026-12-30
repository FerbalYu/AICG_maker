import { API_BASE_URL } from './api';
import type { NarrativeProject } from '../shared/narrative-video';

async function request<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, body === undefined ? undefined : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || data.message || '操作失败');
  return data;
}
export const listNarrativeProjects = () => request<{ items: NarrativeProject[] }>('/api/narrative-projects');
export const saveNarrativeProject = (project: NarrativeProject) => request<NarrativeProject>(
  `/api/narrative-projects${project.id ? `/${encodeURIComponent(project.id)}` : ''}`, project, project.id ? 'PUT' : 'POST',
);
export const assembleNarrativeProject = (id: string) => request<{ videoUrl: string; subtitlesUrl: string }>(`/api/narrative-projects/${encodeURIComponent(id)}/assemble`, {});
export async function uploadNarrativeFile(file: File, kind: 'audio' | 'visual') {
  if (file.size > 40 * 1024 * 1024) throw new Error('文件不能超过 40 MB');
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
  return request<{ url: string; type: 'image' | 'video'; duration?: number }>('/api/narrative-uploads', { data, kind });
}
export const narrativeMediaUrl = (url: string) => url.startsWith('/') ? `${API_BASE_URL}${url}` : url;
