import { useEffect, useState } from 'react';
import { TurnaroundTaskPane } from './TurnaroundTaskPane';
import { VideoTaskPane } from './VideoTaskPane';
import './TasksView.css';

export type TaskTab = 'turnaround' | 'video';

/**
 * 任务进度页按类型分开：`三视图任务`（人物视频三视图）与 `普通视频`（画廊里的视频生成/编辑）。
 * 两类任务的数据源、步骤和可恢复动作都不一样，混在一张表里只会互相干扰。
 * 路由：#/tasks、#/tasks/:id 是三视图；#/tasks/video、#/tasks/video/:id 是普通视频。
 */
function readRoute(): { tab: TaskTab; id: number | null } {
  const hash = window.location.hash;
  const video = hash.match(/^#\/tasks\/video(?:\/(\d+))?$/);
  if (video) return { tab: 'video', id: Number(video[1]) || null };
  const turnaround = hash.match(/^#\/tasks(?:\/(\d+))?$/);
  return { tab: 'turnaround', id: Number(turnaround?.[1]) || null };
}

const TABS: { key: TaskTab; label: string }[] = [
  { key: 'turnaround', label: '三视图任务' },
  { key: 'video', label: '普通视频' },
];

export function TasksView({ onBack, onOpenGeneration }: { onBack(): void; onOpenGeneration?(id: number): void }) {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const navigate = () => setRoute(readRoute());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const select = (tab: TaskTab, id: number) => { window.location.hash = tab === 'video' ? `/tasks/video/${id}` : `/tasks/${id}`; };
  const switchTo = (tab: TaskTab) => { window.location.hash = tab === 'video' ? '/tasks/video' : '/tasks'; };
  return <main className="ct-page">
    <header className="ct-header">
      <div className="ct-title">
        <button type="button" className="ghost-btn" onClick={onBack}>← 返回画廊</button>
        <div><h1>任务进度</h1><p>{route.tab === 'video' ? '普通视频 · 每条视频生成/编辑的状态、失败原因与上游任务号' : '人物视频三视图 · 离开页面后继续处理，可随时回来查看'}</p></div>
      </div>
    </header>
    <nav className="ct-tabs" aria-label="任务类型">
      {TABS.map(tab => <button type="button" key={tab.key} aria-pressed={route.tab === tab.key} onClick={() => switchTo(tab.key)}>{tab.label}</button>)}
    </nav>
    {route.tab === 'video'
      ? <VideoTaskPane selectedId={route.id} onSelect={id => select('video', id)} onOpenGeneration={onOpenGeneration} />
      : <TurnaroundTaskPane selectedId={route.id} onSelect={id => select('turnaround', id)} />}
  </main>;
}
